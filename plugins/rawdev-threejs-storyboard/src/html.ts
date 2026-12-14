// 혼자 열리는 HTML 파일 하나(docs/ko/history/draft_plugin_3d.md 9절 2번): 컷을 골라 보고, 재생하고, 돌려 본다. 인터넷이 없어도 열린다.
// 실행되는 것은 build 때 만든 고정 스크립트(screen/viewer.js 와 Three.js 를 묶은 html-source.js)뿐이고 CSP 가 그 sha256 만 허락한다. 장면은 JSON 칸에만 든다.
// 작업에서 온 글(컷의 이름과 이야기)은 바꿔 적어 넣는다. 스크립트가 돌지 않는 곳에서는 첫 컷의 그림과 컷의 목록이 그대로 보인다.
import { htmlPage, htmlPart, htmlText } from '@aic/plugin-sdk/html-page';
import { TD, type MeshPart, type Model, type SceneBody, type Shot } from './draw.js';
import { HTML_LICENSES, HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './html-source.js';
import { meshOf, type Scene } from './model.ts';
import { draw, lookOf } from './render.ts';
import { many, Reject, sec } from './values.ts';

const PART = 'rawdev.threejs-storyboard';
/** 코어가 받는 글의 한도. 그보다 조금 작게 잡는다. */
const MAX_PAGE = 1024 * 1024 - 2000;
/** 첫 컷의 멈춘 그림에 남겨 두는 글의 길이. 괴수와 크레인이 있는 장면을 성기게 그린 그림이 20만 자쯤이다. */
const LEAST_STILL = 210000;
/** 이만큼 남으면 AI 의 그림만큼 곱게 그린다. */
const FINE_STILL = 400000;

const AT = `[data-aic-part="${PART}"]`;
const CSS = [
  `${AT} { font: 14px/1.45 system-ui, sans-serif; color: #1f2328; }`,
  `${AT} .page { display: grid; grid-template: "see cuts" 1fr "bar cuts" auto / minmax(0, 1fr) 300px; }`,
  `${AT} .see { grid-area: see; position: relative; overflow: hidden; background: #e4e6e8; }`,
  `${AT} .see canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }`,
  `${AT} .see [hidden] { display: none; }`,
  `${AT} .still svg { display: block; width: 100%; height: auto; }`,
  `${AT} .edge { position: absolute; box-shadow: 0 0 0 9999px #e4e6e8; pointer-events: none; }`,
  `${AT} .words { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-height: 240px; padding: 24px; box-sizing: border-box; text-align: center; background: #fff; }`,
  `${AT} .see > .words { position: absolute; inset: 0; }`,
  `${AT} .words p { margin: 0; max-width: 620px; font-size: 17px; white-space: pre-wrap; overflow-wrap: anywhere; }`,
  `${AT} .cuts { grid-area: cuts; overflow: auto; padding: 10px; box-sizing: border-box; border-left: 1px solid #dcdfe3; background: #fff; cursor: auto; touch-action: auto; }`,
  `${AT} .cuts h1 { margin: 0 4px 6px; font-size: 14px; }`,
  `${AT} .cuts .note { margin: 0 4px 8px; font-size: 12.5px; color: #5f6771; overflow-wrap: anywhere; }`,
  `${AT} .cuts ol { margin: 0; padding: 0; list-style: none; }`,
  `${AT} .cuts button { display: block; width: 100%; margin: 0 0 4px; padding: 7px 9px; border: 1px solid transparent; border-radius: 6px; background: none; color: inherit; font: inherit; text-align: left; overflow-wrap: anywhere; }`,
  `${AT} .cuts button:not([disabled]) { cursor: pointer; }`,
  `${AT} .cuts button:not([disabled]):hover { background: #f0f1f3; }`,
  `${AT} .cuts button[aria-current="true"] { border-color: #1f6a8c; background: rgba(31, 106, 140, .12); }`,
  `${AT} .cuts small { color: #5f6771; white-space: nowrap; }`,
  `${AT} .cuts span { display: block; font-size: 13px; color: #40474f; white-space: pre-wrap; }`,
  `${AT} .bar { grid-area: bar; display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #fff; border-top: 1px solid #dcdfe3; cursor: auto; touch-action: auto; }`,
  `${AT} .bar button { height: 32px; min-width: 32px; padding: 0 6px; border: 1px solid #dcdfe3; border-radius: 6px; background: #fff; color: inherit; font: inherit; cursor: pointer; }`,
  `${AT} .bar button:disabled { opacity: .4; cursor: default; }`,
  `${AT} .bar .all { padding: 0 12px; white-space: nowrap; }`,
  `${AT} .bar svg { display: block; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }`,
  `${AT} .bar input { flex: 1; min-width: 40px; accent-color: #1f6a8c; }`,
  `${AT} .clock { font-variant-numeric: tabular-nums; white-space: nowrap; }`,
  `${AT} :focus-visible { outline: 2px solid #1f6a8c; outline-offset: 1px; }`,
  // 스크립트가 켠 뒤에는 창을 채운다. 그림과 목록은 창 안에서 나누고 목록만 내려간다
  `${AT}.aic-live .page { position: absolute; inset: 0; }`,
  `${AT}.aic-live .still { position: absolute; inset: 0; }`,
  `${AT}.aic-live .still svg { height: 100%; }`,
  `@media (max-width: 760px) { ${AT} .page { grid-template: "see" auto "bar" auto "cuts" auto / minmax(0, 1fr); } ${AT}.aic-live .page { grid-template-rows: 46% auto minmax(0, 1fr); } ${AT} .cuts { border-left: 0; border-top: 1px solid #dcdfe3; } }`,
].join('\n');

/** 글의 UTF-8 바이트 수. QuickJS 에는 TextEncoder 가 없다. */
const bytesOf = (s: string) => s.length + (s.match(/[\u0080-\u07ff\ud800-\udfff]/g)?.length ?? 0) + 2 * (s.match(/[\u0800-\ud7ff\ue000-\uffff]/g)?.length ?? 0);

/** 컷들이 보이는 데 쓰는 것만. 쓰지 않는 자세와 움직임과 모양은 빼고, 처음 볼 순간은 언제나 첫 컷이라 비운다. */
function shownBody(m: Scene): SceneBody {
  const { body } = m;
  const played = new Set(body.shots.flatMap((s) => s.play.map((p) => p.clip ?? p.pose)));
  const used = new Set([...body.characters, ...body.props].map((r) => TD.modelOf(m.ix, r.id)?.id));
  return { ...body, poses: body.poses.filter((p) => played.has(p.id)), clips: body.clips.filter((c) => played.has(c.id)), models: body.models.filter((x) => used.has(x.id)), scene: { ...body.scene, active: null } };
}

/** 글만 있는 컷(screen/thumb.js 의 isTextOnly 와 같다). 그림 대신 글을 보인다. */
const textOnly = (s: Shot) => !s.play.length && !s.camera.length;
const cutRow = (s: Shot, i: number) => `<li><button type="button" data-cut="${htmlText(s.id)}" disabled><b>${i + 1}. ${htmlText(s.name)}</b> <small>${sec(s.length)}</small>${s.action ? `<span>${htmlText(s.action)}</span>` : ''}</button></li>`;

/**
 * 파일의 글. 크기를 넘으면 점이 많은 모양부터 부분마다 상자로 바꾸고, 바꾼 모양을 boxes 로 돌려주고 페이지에도 적는다.
 * 첫 컷의 멈춘 그림은 AI 의 그림과 같은 방법으로 그리고, 남은 자리가 적으면 조금 성기게 그린다.
 */
export function storyHtml(m: Scene, revision: string): { html: string; boxes: Model[] } {
  const body = shownBody(m);
  const [first] = body.shots;
  if (!first) throw new Reject('INVALID_STATE', 'The HTML page shows cuts, and there are no cuts yet. Add them with shot.add');
  const page = (still: string, meshes: Record<string, MeshPart[]>, boxes: Model[]) => htmlPage({
    title: 'Storyboard',
    meta: `Made with three.js storyboard, a personal plugin by rawdev for AiCommunicator (AIC), from revision ${revision}`,
    fill: true,
    body: [
      `<!--\nThis file contains parts of the library below.\n\n${HTML_LICENSES}\n-->`,
      htmlPart({
        plugin: PART, label: 'Storyboard', zoom: false, css: CSS, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256, data: { body, meshes },
        content: [
          '<div class="page">',
          `<div class="see"><div class="still">${still}</div></div>`,
          `<div class="cuts"><h1>${many(body.shots.length, 'cut')}, ${sec(m.length)}</h1>`,
          ...(boxes.length ? [`<p class="note">${htmlText(`Shown as plain boxes in 3D, because this file can hold only 1 MB: ${boxes.map((x) => x.name).join(', ')}.`)}</p>`] : []),
          `<ol>${body.shots.map(cutRow).join('\n')}</ol></div>`,
          '</div>',
        ].join('\n'),
      }),
    ],
  });
  // 점과 그림이 없는 페이지를 먼저 재어 남은 자리를 안다. 점은 ASCII 글이라 글자 수가 바이트 수다
  const sizes = body.models.map((x) => ({ x, size: JSON.stringify(meshOf(m, x.id)).length + x.id.length + 4 })).sort((a, b) => a.size - b.size);
  const room = MAX_PAGE - bytesOf(page('', {}, body.models));
  let points = sizes.reduce((n, s) => n + s.size, 0);
  const boxes: Model[] = [];
  while (sizes.length && points > room - LEAST_STILL) { const s = sizes.pop()!; points -= s.size; boxes.push(s.x); }
  if (room < LEAST_STILL) throw new Reject('RESOURCE_LIMIT', 'The cuts, their words and their motion are too large for one HTML file of 1 MB, even with every shape as plain boxes. Make an MP4 on the screen instead, or make the words shorter or the clips simpler');
  const left = room - points;
  const svg = textOnly(first) ? '' : draw(lookOf(m, { shot: first.id, time: 0 }), { max: left, share: left > FINE_STILL ? 1 : 0.4, tries: 1 }).svg;
  // 그림이 남은 자리에 들지 않을 만큼 많이 놓인 컷이면 글을 보인다
  const still = svg && svg.length <= left ? svg : `<div class="words"><b>${htmlText(first.name)}</b><p>${htmlText(first.action)}</p></div>`;
  return { html: page(still, Object.fromEntries(sizes.map(({ x }) => [x.id, meshOf(m, x.id)])), boxes), boxes };
}
