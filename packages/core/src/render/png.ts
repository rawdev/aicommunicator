// SVG 를 PNG 로 바꾼다(032 30절 10번, image-editing.md 12.7절). 사람이 화면에서 PNG 로 저장하는 것(saveOutput 의 png)과 AI 가
// 그림을 그림 내용으로 받는 것(MCP read_image)이 이 함수 하나를 쓴다. 브라우저가 아니라 코어에서 만드는 것은 사람 화면이 닫혀
// 있어도 AI 가 자기가 그린 결과를 보게 하려는 것이다(rawdev 2026-11-18).
// 그리는 일은 resvg(@resvg/resvg-js, 네이티브 모듈)가 한다. 처음 쓸 때 찾으므로 이 컴퓨터에 맞는 바이너리가 없어도 코어는 켜지고
// PNG 만 거절된다. 배경은 칠하지 않아 SVG 의 빈 곳은 투명하게 남는다.
// resvg 는 코어와 다른 프로세스에서 돈다(032 30절 14번, rawdev 2026-11-25). 어떤 SVG 에서는 resvg 가 오류를 돌려주지 않고 멈추는데
// (Rust panic. 예: 그림 밖으로 통째로 나간 묶음에 opacity 나 mask 가 있을 때, 그리는 곳 밖에 걸친 filter), 그러면 그것을 불러온
// 프로세스가 통째로 꺼진다. try/catch 에 잡히지 않고 작업 스레드(worker)로 나누어도 부모까지 꺼진다. 그림은 플러그인과 AI 가 만들므로
// 그런 SVG 하나로 코어가 꺼지지 않게, 그림 하나마다 프로세스 하나를 쓰고 그 프로세스가 꺼지면 그 요청만 거절한다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';

/**
 * resvg 가 읽는 래스터 형식(확인함, 2026-11-25). WebP 는 이 버전의 resvg 가 읽지 못해 빈 그림이 나오므로 넣지 않는다. GIF 는 첫 장면을 그린다.
 * media type 이 내용과 맞아야 읽는다(GIF 를 image/png 로 감싸면 빈 그림이다).
 */
export const REDUCIBLE_RASTERS = ['image/png', 'image/jpeg', 'image/gif'] as const;
export type ReducibleRaster = (typeof REDUCIBLE_RASTERS)[number];

/** saveOutput 의 scale 로 받는 배율. SVG 의 width, height 를 1로 본다. */
export const PNG_SCALES = [1, 2, 4, 8] as const;
/** 가장 긴 변(size)으로 받을 때의 한도. 만든 PNG 의 가장 긴 변도 이것을 넘지 않는다(4096×4096 이 가장 큰 그림이다). */
export const PNG_SIDE_MIN = 16;
export const PNG_SIDE_MAX = 4096;
/**
 * AI 가 읽는 PNG(read_image, read_content)의 바이트 한도. AI 의 입력에 맞춘 값이다. 평평한 색의 그림은 4096 이어도 이보다 훨씬 작다.
 * svgToPng 와 rasterToPng 는 따로 정하지 않으면 이 한도다.
 */
export const MAX_PNG_BYTES = 8 * 1024 * 1024;
/**
 * 파일로 저장하는 PNG(saveOutput 의 png)의 바이트 한도(rawdev 2026-11-29). 사진 같은 그림을 2048 이나 4096 으로 저장하면 8MB 를 쉽게
 * 넘는다(무작위 픽셀 4096×4096 은 약 55MB). 가장 큰 그림인 4096×4096 RGBA 를 압축 없이 담아도(픽셀 64MB 와 줄마다 1바이트, zlib 과
 * 조각 머리) 들어가는 값이다.
 */
export const MAX_SAVED_PNG_BYTES = 72 * 1024 * 1024;

/**
 * 코어가 그릴 SVG 에 넣을 그림 파일 하나(작업의 파일, 032 37절 9번). token 은 코어가 SVG 글의 그 자리(href 의 값)에 둔 글이고, path 는 코어가
 * 그 요청을 위해 만든 임시 폴더의 파일이다. 그리는 프로세스가 파일을 읽어 token 을 data: 주소로 바꾼다. 그래서 그림의 바이트와 base64 글은
 * 코어가 아니라 그 프로세스의 메모리에만 든다. 경로는 이 목록에서만 오고 SVG 글에서는 읽지 않는다.
 */
export interface SvgFile {
  token: string;
  path: string;
  mediaType: string;
}

/**
 * 그릴 SVG 의 파일 자리에 두는 글. data: 로 시작하므로 바깥 href 의 거절(checkSvgReferences)을 지난다. nonce 는 요청마다 새로 지은 값이라
 * 플러그인이 SVG 에 같은 글을 미리 적어 둘 수 없다(적어도 바뀌는 것은 코어가 고른 그림뿐이다).
 */
export const svgFileToken = (nonce: string, n: number) => `data:aic-file;${nonce}-${n}`;
const SVG_FILE_TOKEN = /^data:aic-file;[0-9a-f]{32}-\d+$/;

/** 배율이나 가장 긴 변의 픽셀 수. */
export type PngSize = { scale: number } | { side: number };

export interface Png {
  bytes: Buffer;
  width: number;
  height: number;
  /** SVG 의 원래 크기(width, height 나 viewBox). */
  svgWidth: number;
  svgHeight: number;
}

/** 그리는 프로세스가 답하기를 기다리는 시간. 넘으면 그 프로세스를 끄고 거절한다. */
export const PNG_RENDER_TIMEOUT_MS = 60_000;

/**
 * 그리는 프로세스의 프로그램. node -e 로 돌린다. 명령줄에 실리므로 ASCII 로만 쓰고, 사람이 읽는 글은 부모가 만든다.
 * 표준 입력으로 요청(JSON) 하나를 받아 표준 출력에 머리 한 줄(JSON)과 PNG 바이트를 쓰고 끝난다. 그림 하나에 프로세스 하나다.
 * resvg 가 멈추면 머리를 쓰기 전에 프로세스가 꺼진다. 부모는 머리가 없는 것으로 그것을 안다.
 */
const CHILD = `
const lib = require(process.argv[1]);
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const out = (head, bytes) => { process.stdout.write(JSON.stringify(head) + '\\n'); if (bytes) process.stdout.write(bytes); };
  let req;
  try { req = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return out({ fail: 'request' }); }
  if (req.files) {
    try { for (const f of req.files) req.svg = req.svg.split(f.token).join('data:' + f.mediaType + ';base64,' + require('fs').readFileSync(f.path).toString('base64')); } catch (e) { return out({ fail: 'file', detail: String(e && e.code || 'read') }); }
  }
  let svgWidth;
  let svgHeight;
  if (req.raster) {
    const r = req.raster;
    try { req.svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + r.width + '" height="' + r.height + '" viewBox="0 0 ' + r.width + ' ' + r.height + '"><image href="data:' + r.mediaType + ';base64,' + require('fs').readFileSync(r.path).toString('base64') + '" width="' + r.width + '" height="' + r.height + '" preserveAspectRatio="none"/></svg>'; } catch (e) { return out({ fail: 'read', detail: String(e && e.message || e) }); }
    svgWidth = r.width;
    svgHeight = r.height;
  } else {
    let probe;
    try { probe = new lib.Resvg(req.svg, { font: { loadSystemFonts: false }, logLevel: 'off' }); } catch (e) { return out({ fail: 'read', detail: String(e && e.message || e) }); }
    svgWidth = probe.width;
    svgHeight = probe.height;
  }
  if (!(svgWidth > 0 && svgHeight > 0)) return out({ fail: 'size', svgWidth, svgHeight });
  const wide = svgWidth >= svgHeight;
  let width;
  let height;
  if (req.side) {
    width = wide ? req.side : Math.max(1, Math.round((svgWidth * req.side) / svgHeight));
    height = wide ? Math.max(1, Math.round((svgHeight * req.side) / svgWidth)) : req.side;
  } else {
    width = Math.max(1, Math.round(svgWidth * req.scale));
    height = Math.max(1, Math.round(svgHeight * req.scale));
  }
  if (Math.max(width, height) > req.sideMax) return out({ fail: 'big', width, height });
  const fitTo = req.side ? (wide ? { mode: 'width', value: req.side } : { mode: 'height', value: req.side }) : { mode: 'zoom', value: req.scale };
  let image;
  try { image = new lib.Resvg(req.svg, { fitTo, font: { loadSystemFonts: !!req.text }, logLevel: 'off' }).render(); } catch (e) { return out({ fail: 'draw', detail: String(e && e.message || e) }); }
  const bytes = image.asPng();
  if (bytes.length > req.maxBytes) return out({ fail: 'bytes', bytes: bytes.length });
  out({ ok: true, width: image.width, height: image.height, svgWidth, svgHeight, bytes: bytes.length }, bytes);
});
`;

/** resvg 모듈의 절대 경로. 그리는 프로세스는 작업 폴더가 어디든 이 경로로 불러온다. 찾지 못하면 PNG 만 거절한다. */
let modulePath: string | null = null;
function rendererModule(): string {
  if (modulePath) return modulePath;
  try {
    modulePath = createRequire(import.meta.url).resolve('@resvg/resvg-js');
  } catch (e) {
    throw new AicError('UNSUPPORTED_CAPABILITY', `Could not find resvg, which makes PNG, on this computer (${(e as Error).message}). Saving as SVG`);
  }
  return modulePath;
}

type Renderer = ChildProcess & { stdin: NonNullable<ChildProcess['stdin']>; stdout: NonNullable<ChildProcess['stdout']>; stderr: NonNullable<ChildProcess['stderr']> };

/** 일을 받기 전의 프로세스가 코어를 붙잡지 않게 한다(refs 가 false). 일을 맡기면 답이 올 때까지 붙잡는다. */
function hold(child: Renderer, refs: boolean): void {
  const handles = [child, child.stdin, child.stdout, child.stderr] as Array<{ ref?: () => void; unref?: () => void }>;
  for (const h of handles) (refs ? h.ref : h.unref)?.call(h);
}

function startRenderer(): Renderer {
  const child = spawn(process.execPath, ['-e', CHILD, rendererModule()], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) as Renderer;
  // 미리 띄워 둔 프로세스가 스스로 꺼져도(바이너리가 맞지 않음) 코어가 그 오류로 꺼지지 않게 한다. 쓸 때 다시 본다
  child.on('error', () => undefined);
  child.stdin.on('error', () => undefined);
  hold(child, false);
  return child;
}

/** 다음 그림을 위해 미리 띄워 둔 프로세스. 프로세스를 띄우는 시간(수십 ms)을 그림 요청에서 뺀다. 코어가 끝나면 입력이 닫혀 함께 끝난다. */
let spare: Renderer | null = null;

function takeRenderer(): Renderer {
  const child = spare && spare.exitCode === null && !spare.killed ? spare : startRenderer();
  spare = null;
  // 다음 것을 미리 띄운다. 찾지 못하는 컴퓨터에서는 띄우지 않는다(위에서 이미 던졌다)
  setImmediate(() => {
    try {
      spare ??= startRenderer();
    } catch {
      spare = null;
    }
  });
  return child;
}

interface RenderRequest {
  svg: string;
  /** 래스터 그림(PNG, JPEG, GIF) 파일을 축소한다(rasterToPng). 그리는 프로세스가 파일을 읽어 data: 그림 하나의 SVG 로 감싼다. */
  raster?: { path: string; mediaType: ReducibleRaster; width: number; height: number };
  /** svg 의 파일 자리에 넣을 그림 파일들(SvgFile). 그리는 프로세스가 읽어 data: 주소로 바꾼 뒤 그린다. */
  files?: SvgFile[];
  side?: number;
  scale?: number;
  sideMax: number;
  maxBytes: number;
  text: boolean;
}

type RenderHead =
  | { ok: true; width: number; height: number; svgWidth: number; svgHeight: number; bytes: number }
  | { fail: 'request' | 'file' | 'read' | 'size' | 'big' | 'draw' | 'bytes'; detail?: string; width?: number; height?: number; svgWidth?: number; svgHeight?: number; bytes?: number };

/** 프로세스 하나에 그림 하나를 맡긴다. 머리와 PNG 바이트를 돌려주고, 프로세스가 답 없이 꺼지면 crashed 다. */
function renderInChild(req: RenderRequest, waitMs: number = PNG_RENDER_TIMEOUT_MS): Promise<{ head: RenderHead; png: Buffer } | { crashed: string }> {
  return new Promise((resolve) => {
    const child = takeRenderer();
    hold(child, true);
    const out: Buffer[] = [];
    let err = '';
    let done = false;
    const finish = (result: { head: RenderHead; png: Buffer } | { crashed: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ crashed: `Stopped because it did not finish within ${waitMs / 1000} seconds` });
    }, waitMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => {
      if (err.length < 2000) err += c.toString('utf8');
    });
    child.on('error', (e) => finish({ crashed: `Could not start the drawing process (${e.message})` }));
    child.on('close', (code, signal) => {
      const all = Buffer.concat(out);
      const nl = all.indexOf(0x0a);
      if (nl >= 0) {
        try {
          const head = JSON.parse(all.subarray(0, nl).toString('utf8')) as RenderHead;
          const png = all.subarray(nl + 1);
          if (!('ok' in head) || png.length === head.bytes) return finish({ head, png });
        } catch {
          // 머리를 읽지 못하면 꺼진 것으로 본다
        }
      }
      // resvg 가 멈추며 남긴 글의 첫 줄(어디서 멈췄는지)을 함께 적는다. 경로는 뺀다
      const where = /panicked at [^\n]*?([\w-]+[\\/][\w-]+\.rs:\d+)/.exec(err)?.[1]?.replace(/\\/g, '/');
      finish({ crashed: `exit code ${code ?? signal ?? '?'}${where ? `, ${where}` : ''}` });
    });
    child.stdin.end(JSON.stringify(req));
  });
}

/**
 * 받은 크기를 검사한다. scale 은 1, 2, 4, 8 가운데 하나, size 는 가장 긴 변의 픽셀 수(정수, min 부터 max 까지)다. 둘을 함께 주면
 * 거절하고, 둘 다 없으면 fallback 이다.
 */
export function pngSize(input: { scale?: unknown; size?: unknown }, fallback: PngSize = { scale: 1 }, limits: { min: number; max: number } = { min: PNG_SIDE_MIN, max: PNG_SIDE_MAX }): PngSize {
  const { scale, size } = input;
  if (scale !== undefined && size !== undefined) throw new AicError('INVALID_INPUT', 'Do not give scale and size together. Give only scale for a ratio, or only size for the pixel count of the longest side');
  if (scale !== undefined) {
    if (!PNG_SCALES.includes(scale as (typeof PNG_SCALES)[number])) throw new AicError('INVALID_INPUT', `scale is one of ${PNG_SCALES.join(', ')} (received ${JSON.stringify(scale)})`);
    return { scale: scale as number };
  }
  if (size !== undefined) {
    if (typeof size !== 'number' || !Number.isInteger(size) || size < limits.min || size > limits.max) {
      throw new AicError('INVALID_INPUT', `size is the pixel count of the longest side, an integer from ${limits.min} to ${limits.max} (received ${JSON.stringify(size)})`);
    }
    return { side: size };
  }
  return fallback;
}

// 바깥 파일을 가리키는 href. resvg 는 image 의 href 가 경로면 이 컴퓨터의 파일을 읽는다(절대 경로와 작업 폴더 기준 경로 모두).
// 그러면 플러그인이나 AI 가 쓴 그림으로 이 컴퓨터의 그림 파일을 PNG 에 담아 AI 에게 보일 수 있다. 화면도 sandbox 의 CSP 로 바깥
// 그림을 그리지 않으므로, #id 와 data: 가 아닌 href 가 있으면 그리지 않는다. 링크(a)의 href 는 불러오지 않으므로 뺀다. 엔티티
// 선언은 href 의 글을 바꿀 수 있어 받지 않는다. data: 로 넣은 SVG 안의 image 는 resvg 가 읽지 않는다(확인함).
// 따옴표 안의 > 로 태그가 일찍 끝난 것처럼 보이지 않게 따옴표 글은 통째로 건너뛴다.
const TAG = /<\s*([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const HREF = /(?:^|\s)(?:[\w.-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const TEXT = /<\s*(?:[\w.-]+:)?(?:text|tspan|textPath)\b/;

/** 바깥 파일이나 주소를 가리키는 것이 있으면 거절한다. */
export function checkSvgReferences(svg: string): void {
  if (/<!ENTITY/i.test(svg)) throw new AicError('INVALID_INPUT', 'The SVG has an entity declaration (<!ENTITY), so it is not made into PNG');
  for (const tag of svg.matchAll(TAG)) {
    const name = tag[1].toLowerCase().split(':').pop();
    if (name === 'a') continue;
    for (const m of tag[2].matchAll(HREF)) {
      const href = (m[1] ?? m[2] ?? '').trim();
      if (href.startsWith('#') || /^data:/i.test(href)) continue;
      throw new AicError('INVALID_INPUT', `<${tag[1]}> of the SVG points to an outside file or address (${href.slice(0, 80)}), so it is not made into PNG. Put pictures in as data: addresses`);
    }
  }
}

/**
 * SVG 글을 PNG 로 만든다. 글자가 있을 때만 이 컴퓨터의 글꼴을 읽는다(읽는 데 수백 ms 가 든다). 읽기와 그리기는 다른 프로세스에서
 * 하므로 코어의 다른 요청을 막지 않고, resvg 가 멈춰도 코어는 꺼지지 않는다. 그때는 INVALID_INPUT, 이유 renderer_crashed 로 이
 * 요청만 거절한다. 부르는 쪽은 저장 작업 밖에서 부른다.
 * files 는 svg 의 파일 자리(svgFileToken)에 넣을 그림 파일이다(SvgFile). 바깥 href 의 검사는 넣기 전의 글로 한다. 넣는 것은 data: 주소뿐이다.
 * maxBytes 는 만든 PNG 의 바이트 한도이고 빼면 AI 가 읽는 그림의 한도(MAX_PNG_BYTES)다. 파일로 저장하는 PNG 는 MAX_SAVED_PNG_BYTES 를 준다.
 * waitMs 는 그리기를 기다리는 시간이고 빼면 PNG_RENDER_TIMEOUT_MS 다.
 */
export async function svgToPng(svg: string, size: PngSize, opts: { files?: SvgFile[]; maxBytes?: number; waitMs?: number } = {}): Promise<Png> {
  checkSvgReferences(svg);
  const files = opts.files ?? [];
  if (!files.every((f) => SVG_FILE_TOKEN.test(f.token) && path.isAbsolute(f.path))) throw new AicError('PLUGIN_FAILURE', 'The place or path of the picture file to draw does not have the shape the core decided');
  const maxBytes = opts.maxBytes ?? MAX_PNG_BYTES;
  rendererModule();
  return pngOf(
    await renderInChild({
      svg,
      ...(files.length ? { files } : {}),
      ...('side' in size ? { side: size.side } : { scale: size.scale }),
      sideMax: PNG_SIDE_MAX,
      maxBytes,
      text: TEXT.test(svg),
    }, opts.waitMs),
    maxBytes,
  );
}

/**
 * 래스터 그림 파일(PNG, JPEG, GIF)을 가장 긴 변이 side 인 PNG 로 줄인다(작업 파일의 줄인 그림, rawdev 2026-11-25). 그리는 프로세스가 파일을 읽어
 * data: 그림 하나만 든 SVG 로 감싸 resvg 로 그린다. 그래서 원본의 바이트와 base64 글은 코어가 아니라 그 프로세스의 메모리에만 든다.
 * width, height 는 원본의 크기다(부르는 쪽이 머리에서 읽었다). 실패하면 svgToPng 와 같은 거절을 던진다.
 */
export async function rasterToPng(file: string, mediaType: ReducibleRaster, width: number, height: number, side: number): Promise<Png> {
  if (!REDUCIBLE_RASTERS.includes(mediaType)) throw new AicError('INVALID_INPUT', `The formats that can be reduced are ${REDUCIBLE_RASTERS.join(', ')} (received ${String(mediaType)})`);
  if (![width, height, side].every((n) => Number.isInteger(n) && n > 0)) throw new AicError('INVALID_INPUT', 'The size of the picture to reduce is invalid');
  rendererModule();
  return pngOf(await renderInChild({ svg: '', raster: { path: file, mediaType, width, height }, side, sideMax: PNG_SIDE_MAX, maxBytes: MAX_PNG_BYTES, text: false }), MAX_PNG_BYTES);
}

/** 그리는 프로세스의 답을 PNG 나 거절로 바꾼다. maxBytes 는 그 요청의 바이트 한도다(거절의 글에 적는다). */
function pngOf(result: { head: RenderHead; png: Buffer } | { crashed: string }, maxBytes: number): Png {
  if ('crashed' in result) {
    throw new AicError(
      'INVALID_INPUT',
      `The drawing program (resvg) stopped while drawing the SVG (${result.crashed}). Nothing was made and the core keeps running. This happens when a group that lies entirely outside the picture has opacity or mask, or when a filter reaches outside the drawn area. Remove those and try again`,
      'renderer_crashed',
    );
  }
  const { head, png } = result;
  if ('ok' in head) return { bytes: png, width: head.width, height: head.height, svgWidth: head.svgWidth, svgHeight: head.svgHeight };
  switch (head.fail) {
    case 'file':
      throw new AicError('INVALID_STATE', `Could not read the work file to draw (${head.detail ?? ''}). Nothing was made`);
    case 'read':
      throw new AicError('INVALID_INPUT', `Could not read the SVG: ${head.detail ?? ''}`);
    case 'size':
      throw new AicError('INVALID_INPUT', `The size of the SVG (${head.svgWidth}×${head.svgHeight}) is invalid`);
    case 'big':
      throw new AicError('RESOURCE_LIMIT', `The PNG is too large at ${head.width}×${head.height} (longest side limit ${PNG_SIDE_MAX}px). Lower the scale or set the longest side (size)`);
    case 'bytes':
      throw new AicError('RESOURCE_LIMIT', `The PNG is too large (${head.bytes} bytes, limit ${maxBytes} bytes). Make it smaller`);
    case 'draw':
      throw new AicError('INVALID_INPUT', `Could not draw the SVG: ${head.detail ?? ''}`);
    default:
      throw new AicError('PLUGIN_FAILURE', 'The drawing process could not read the request');
  }
}

/** 미리 띄워 둔 그리는 프로세스를 끈다. 코어를 끌 때와 시험이 끝날 때 부른다. 부르지 않아도 코어가 끝나면 함께 끝난다. */
export function stopPngRenderer(): void {
  spare?.kill();
  spare = null;
}
