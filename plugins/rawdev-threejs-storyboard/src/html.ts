// 혼자 열리는 HTML 파일 하나(docs/ko/history/draft_plugin_3d.md 9절 2번): 컷을 골라 보고, 재생하고, 돌려 본다. 인터넷이 없어도 열린다.
// 실행되는 것은 build 때 만든 고정 스크립트(screen/viewer.js 와 Three.js 를 묶은 html-source.js)뿐이고 CSP 가 그 sha256 만 허락한다. 장면은 JSON 칸에만 든다.
// 화면(screen/export.js)과 논리(renderOutput)가 같은 코드로 만든다. 사람이 내보내면 화면이 만들어 작업의 파일로 넣으므로 LARGEST_PAGE 까지이고, 화면 없이 AI 가
// save_output 으로 저장하면 논리가 만들어 논리가 돌려줄 수 있는 글의 한도(AI_PAGE)까지다. 화면에 들어가므로 shape.js 를 부르는 파일(values.ts, model.ts)은 타입만 쓴다.
// 작업에서 온 글(컷의 이름과 이야기)은 바꿔 적어 넣는다. 스크립트가 돌지 않는 곳에서는 첫 컷의 그림과 컷의 목록이 그대로 보인다.
import { htmlPage, htmlPart, htmlText } from '@aic/plugin-sdk/html-page';
import { TD, type Index, type MeshPart, type Model, type SceneBody, type Shot } from './draw.js';
import { HTML_LICENSES, HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './html-source.js';
import { draw } from './sheet.ts';
import { many, Reject, sec } from './words.ts';

const PART = 'rawdev.threejs-storyboard';
/**
 * 논리가 만드는 파일의 한도. 막는 것은 논리가 돌려주는 값의 8MB 다(logic.ts 의 RESULT_TEXT, rawdev 가 그대로 두기로 함). 그 값은 페이지를 JSON 으로 적은
 * 글자 수라서 따옴표와 역슬래시가 한 글자씩 늘어난다. 괴수 장면에서 1.5% 쯤 늘었으므로 7MB 로 여유를 둔다. 4MB 이던 때(0.1.2, 0.1.3)는 plugin-sdk 의
 * htmlPage 가 JSON 칸을 정규식으로 찾아 QuickJS 의 64MB 를 페이지 5MB 쯤에서 넘었다. ca3047f 에서 indexOf 로 바뀌었다(2026-12-15).
 * AIC 1.18 까지는 코어가 1MB 를 넘는 파일을 거절했다. 0.1.3 부터 manifest 의 requires.aic 가 1.19.0 이라 그런 AIC 에는 설치되지 않는다.
 * 0.1.4 의 다음 버전부터 파일에 둔 모양은 페이지의 글에 점이 들지 않으므로(JSON 자리) 이 한도와 상자로 바꾸기는 점이 record 안에 있는 옛 모양에만 걸린다.
 */
export const AI_PAGE = 7 * 1024 * 1024;
/** 화면이 만드는 파일의 한도. 브라우저가 이보다 큰 HTML 을 제대로 열지 못한다(코어의 MAX_MERGED_HTML_BYTES 와 같다, rawdev 2026-11-25). */
export const LARGEST_PAGE = 100 * 1024 * 1024;
/** 멈춘 그림은 자리가 남아도 이보다 길게 그리지 않는다. */
const MOST_STILL = 1000000;
/** 첫 컷의 멈춘 그림에 남겨 두는 글의 길이. 괴수와 크레인이 있는 장면을 성기게 그린 그림이 20만 자쯤이다. */
const LEAST_STILL = 192000;
/** 이만큼 남으면 조금 더 곱게 그린다. 그래도 AI 의 그림의 절반이다. 멈춘 그림은 스크립트가 돌기 전에만 보이고, 모양이 많으면 그리는 데 1초를 넘게 쓴다. */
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

/** 글의 UTF-8 바이트 수. QuickJS 에는 TextEncoder 가 없고, 몇 MB 의 글에 정규식을 쓰면 QuickJS 의 정규식이 메모리를 다 쓴다. 짝을 이룬 서로게이트는 둘이 4바이트다. */
const bytesOf = (s: string) => {
  let n = s.length;
  for (let i = 0, end = s.length; i < end; i += 1) { const c = s.charCodeAt(i); if (c >= 0x80) n += c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 1 : 2; }
  return n;
};

/** 컷들이 보이는 데 쓰는 것만. 쓰지 않는 자세와 움직임과 모양은 빼고, 처음 볼 순간은 언제나 첫 컷이라 비운다. */
function shownBody(body: SceneBody, ix: Index): SceneBody {
  const played = new Set(body.shots.flatMap((s) => s.play.map((p) => p.clip ?? p.pose)));
  const used = new Set([...body.characters, ...body.props].map((r) => TD.modelOf(ix, r.id)?.id));
  for (const id of used) if (id) for (const variant of ix.models.get(id)?.lods ?? []) if (variant) used.add(variant);
  // 화면의 body(read.ts 의 screenJson)에는 결과물의 목록, 컷이 시작하는 시각, 모양의 줄 수 같은 것도 있으므로 그리는 데 쓰는 칸만 고른다
  const shots = body.shots.map((s) => { const { start, references, ...shot } = s as Shot & { start?: number }; return shot; });
  return { characters: body.characters, props: body.props, shots, camera: body.camera, light: body.light, poses: body.poses.filter((p) => played.has(p.id)), clips: body.clips.filter((c) => played.has(c.id)), models: body.models.filter((x) => used.has(x.id)).map(({ id, name, joints, parts, digest, lods }) => ({ id, name, joints, parts, digest, ...(lods ? { lods } : {}) })), scene: { ...body.scene, active: null } };
}

/** 글만 있는 컷(screen/thumb.js 의 isTextOnly 와 같다). 그림 대신 글을 보인다. */
const textOnly = (s: Shot) => !s.play.length && !s.camera.length;
const cutRow = (s: Shot, i: number) => `<li><button type="button" data-cut="${htmlText(s.id)}" disabled><b>${i + 1}. ${htmlText(s.name)}</b> <small>${sec(s.length)}</small>${s.action ? `<span>${htmlText(s.action)}</span>` : ''}</button></li>`;

/** 출력의 JSON 자리 하나(PluginOutput 의 assets). 코어가 내려받을 때 데이터 칸의 "asset:<key>" 를 그 파일의 JSON 으로 바꾼다. */
export interface JsonAsset { key: string; file: string; as: 'json' }

/**
 * 파일의 글. max 는 파일의 한도(바이트)다. 한도를 넘으면 점이 많은 모양부터 부분마다 상자로 바꾸고, 바꾼 모양을 boxes 로 돌려주고 페이지에도 적는다.
 * files 는 점이 ix 에 없는 모양의 모양 파일 id 다(모양 id 마다). 논리가 만들 때 파일에 둔 모양은 점을 넣지 않고 데이터 칸에 "asset:<key>" 를 두고 assets 로
 * 알린다. 코어가 내려받을 때 그 파일의 JSON 을 넣으므로 이 모양은 한도와 상자로 바꾸기에 들지 않는다(docs/ko/history/draft_3d_shape_files.md 6.3절).
 * 점도 파일도 없는 모양은 보기가 상자로 그리고 페이지에 적는다.
 * 첫 컷의 멈춘 그림은 AI 의 그림과 같은 방법으로 그리고, 남은 자리가 적으면 조금 성기게 그린다. 점이 없는 모양은 그 그림에서 상자다.
 */
export function storyHtml(scene: { body: SceneBody; ix: Index }, revision: string, max: number, files: Record<string, string> = {}, glb: Record<string, string> = {}): { html: string; boxes: Model[]; assets: JsonAsset[] } {
  const { ix } = scene;
  const body = shownBody(scene.body, ix);
  const limit = `${Math.ceil(max / (1024 * 1024))} MB`;
  const [first] = body.shots;
  if (!first) throw new Reject('INVALID_STATE', 'The HTML page shows cuts, and there are no cuts yet. Add them with shot.add');
  const filed = body.models.filter((x) => !ix.meshes[x.id] && files[x.id] !== undefined);
  const lost = body.models.filter((x) => !ix.meshes[x.id] && files[x.id] === undefined);
  const assets: JsonAsset[] = filed.map((x) => ({ key: `shape-${x.id}`, file: files[x.id], as: 'json' }));
  const refs: Record<string, string> = Object.fromEntries(assets.map((a, n) => [filed[n].id, `asset:${a.key}`]));
  const page = (still: string, meshes: Record<string, MeshPart[] | string>, boxes: Model[], linked: Record<string, string> = {}) => htmlPage({
    title: 'Storyboard',
    meta: `Made with three.js storyboard, a personal plugin by rawdev for AiCommunicator (AIC), from revision ${revision}`,
    fill: true,
    body: [
      `<!--\nThis file contains parts of the library below.\n\n${HTML_LICENSES}\n-->`,
      htmlPart({
        plugin: PART, label: 'Storyboard', zoom: false, css: CSS, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256, data: { body, meshes, ...(Object.keys(linked).length ? { glb: linked } : {}) },
        content: [
          '<div class="page">',
          `<div class="see"><div class="still">${still}</div></div>`,
          `<div class="cuts"><h1>${many(body.shots.length, 'cut')}, ${sec(body.shots.reduce((n, s) => n + s.length, 0))}</h1>`,
          ...(boxes.length ? [`<p class="note">${htmlText(`Shown as plain boxes in 3D, because this file can hold only ${limit}: ${boxes.map((x) => x.name).join(', ')}.`)}</p>`] : []),
          ...(lost.length ? [`<p class="note">${htmlText(`Shown as plain boxes in 3D, because their points could not be read: ${lost.map((x) => x.name).join(', ')}.`)}</p>`] : []),
          `<ol>${body.shots.map(cutRow).join('\n')}</ol></div>`,
          '</div>',
        ].join('\n'),
      }),
    ],
  });
  // 점과 그림이 없는 페이지를 먼저 재어 남은 자리를 안다. 점은 ASCII 글이라 글자 수가 바이트 수다
  const sizes = body.models.filter((x) => ix.meshes[x.id]).map((x) => ({ x, size: JSON.stringify(ix.meshes[x.id]).length + x.id.length + 4 })).sort((a, b) => a.size - b.size);
  const glbSize = Object.entries(glb).reduce((n, [id, data]) => n + id.length + data.length + 6, 10);
  const room = max - bytesOf(page('', refs, sizes.map((s) => s.x))) - (Object.keys(glb).length ? glbSize : 0);
  if (room < LEAST_STILL && Object.keys(glb).length) throw new Reject('RESOURCE_LIMIT', `The linked GLB files and storyboard do not fit in this ${limit} HTML export`);
  let points = sizes.reduce((n, s) => n + s.size, 0);
  const boxes: Model[] = [];
  while (sizes.length && points > room - LEAST_STILL) { const s = sizes.pop()!; points -= s.size; boxes.push(s.x); }
  if (room < LEAST_STILL) throw new Reject('RESOURCE_LIMIT', `The cuts, their words and their motion are too large for one HTML file of ${limit}, even with every shape as plain boxes. ${max < LARGEST_PAGE ? 'Ask the person to press Export and HTML page on the screen, which can make a file of up to 100 MB' : 'Make an MP4 instead, or make the words shorter or the clips simpler'}`);
  const left = room - points;
  const look = { ix, cells: [{ when: { shot: first.id, t: 0 }, camera: null, preset: null, title: '' }], columns: 1, ids: false, skeleton: false, labels: false, highlight: null, name: '' };
  const svg = textOnly(first) ? '' : draw(look, { max: Math.min(left, MOST_STILL), share: left > FINE_STILL ? 0.5 : 0.3, tries: 1 }).svg;
  // 그림이 남은 자리에 들지 않을 만큼 많이 놓인 컷이면 글을 보인다
  const still = svg && svg.length <= left ? svg : `<div class="words"><b>${htmlText(first.name)}</b><p>${htmlText(first.action)}</p></div>`;
  return { html: page(still, { ...refs, ...Object.fromEntries(sizes.map(({ x }) => [x.id, ix.meshes[x.id]])) }, boxes, glb), boxes, assets };
}
