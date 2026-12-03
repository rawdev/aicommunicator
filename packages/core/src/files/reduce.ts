// 작업 파일의 줄인 모양(rawdev 2026-11-25 "해당 파일을 축소 시켜서 ai가 읽기 가능한, 혹은 다른 파일에서 참조가 가능한 형태가 되었으면").
// 받을 때 한 번 만들어 작업의 blob 으로 둔다. 만드는 것은 표(REDUCERS)의 차례대로 처음 맞는 하나가 한다. 지금은 큰 그림의 줄인 PNG 와 긴
// 글의 앞부분 둘이다. 새 종류(PDF 에서 꺼낸 글, 영상의 한 장면)는 이 표에 함수 하나를 더하면 되고 스키마는 바뀌지 않는다. 모르는 파일은
// 줄인 모양이 없다(그 파일을 쓰는 플러그인이 설명한다, rawdev 2026-11-25 "모르는 파일을 설명하는게 플러그인의 역할 아냐?").
// 화면에 보일 것이 없는 파일에는 카드(fileCard)를 읽을 때마다 그린다. 카드는 저장하지 않는다.
import fs from 'node:fs';
import type { FileLimits } from '../engine/engine.ts';
import { REDUCIBLE_RASTERS, rasterToPng, svgToPng, type ReducibleRaster } from '../render/png.ts';
import type { WorkFileKind } from '../store/store.ts';
import { leadingText } from './detect.ts';

/** 받는 파일에 대해 아는 것. 만드는 함수가 읽는다. */
export interface ReduceInput {
  /** 받은 파일(임시 파일)의 경로. */
  file: string;
  mediaType: string;
  kind: WorkFileKind;
  encoding: string | null;
  bytes: number;
  width: number | null;
  height: number | null;
  large: boolean;
  /** 파일의 앞부분(detect.ts 의 HEAD_BYTES). */
  head: Buffer;
  /** 글 파일의 글자 수(코드 포인트). 글이 아니면 null 이다. */
  textChars: number | null;
  limits: FileLimits;
  /**
   * 작업 폴더의 파일이다(work-folder.md 4절 2번). 원본이 DB 에 없으므로 작은 그림과 짧은 글도 줄인 모양을 만든다. 폴더가 없거나 파일이 바뀌어도
   * AI 와 플러그인 논리가 읽는 기록이 남게 하려는 것이다.
   */
  folder?: boolean;
}

export interface Reduced {
  kind: 'image' | 'text';
  bytes: Buffer;
}

/** 줄인 모양을 만드는 것 하나. applies 가 맞으면 make 가 만든다. make 가 null 이면 줄인 모양이 없다. */
export interface ReducedMaker {
  name: string;
  applies(input: ReduceInput): boolean;
  make(input: ReduceInput): Promise<Reduced | null>;
}

export const REDUCERS: ReducedMaker[] = [
  {
    // 큰 그림: 가장 긴 변이 previewSide 를 넘거나 큰 파일이면 가장 긴 변이 previewSide(작으면 그 크기)인 PNG. 작은 그림은 원본이 줄인 모양이다.
    // 큰 파일은 변이 짧아도 만든다. 원본을 지운 뒤에도 보일 것이 남게 한다. 원본이 reduceImageMaxBytes 를 넘으면 만들지 않는다
    name: 'picture',
    applies: (i) =>
      (REDUCIBLE_RASTERS as readonly string[]).includes(i.mediaType) &&
      i.width !== null &&
      i.height !== null &&
      i.bytes <= i.limits.reduceImageMaxBytes &&
      (i.large || i.folder === true || Math.max(i.width, i.height) > i.limits.previewSide),
    async make(i) {
      const side = Math.max(16, Math.min(i.limits.previewSide, Math.max(i.width!, i.height!)));
      const png = await rasterToPng(i.file, i.mediaType as ReducibleRaster, i.width!, i.height!, side);
      return { kind: 'image', bytes: png.bytes };
    },
  },
  {
    // 긴 글: 처음 reducedTextChars 글자(코드 포인트, 글자 가운데를 자르지 않는다)를 UTF-8 로. 덧붙이는 말은 없다. 짧은 글은 원본이 줄인 모양이다.
    // 작업 폴더의 글 파일은 짧아도 만든다(원본이 DB 에 없다)
    name: 'text-head',
    applies: (i) => i.kind === 'text' && i.encoding !== null && i.textChars !== null && (i.textChars > i.limits.reducedTextChars || i.folder === true),
    async make(i) {
      return { kind: 'text', bytes: Buffer.from(leadingText(i.head, i.encoding!, i.limits.reducedTextChars), 'utf8') };
    },
  },
  {
    // 작업 폴더의 SVG: 가장 긴 변이 previewSide(작으면 그 크기)인 PNG. DB 의 SVG 는 원본(10MB 까지)이 blob 에 있어 줄인 모양이 필요 없다
    name: 'svg-picture',
    applies: (i) => i.folder === true && i.mediaType === 'image/svg+xml',
    async make(i) {
      const svg = await fs.promises.readFile(i.file, 'utf8');
      const longest = i.width && i.height ? Math.max(i.width, i.height) : i.limits.previewSide;
      const png = await svgToPng(svg, { side: Math.max(16, Math.min(i.limits.previewSide, Math.round(longest))) });
      return { kind: 'image', bytes: png.bytes };
    },
  },
];

/** 표의 차례대로 처음 맞는 것이 만든다. 만들다 실패하면(그리는 프로그램이 멈춤) 줄인 모양 없이 받고 그 까닭을 돌려준다. */
export async function makeReduced(input: ReduceInput): Promise<{ reduced: Reduced | null; note: string | null }> {
  const maker = REDUCERS.find((m) => m.applies(input));
  if (!maker) return { reduced: null, note: null };
  try {
    return { reduced: await maker.make(input), note: null };
  } catch (e) {
    return { reduced: null, note: `Could not make the reduced form (${maker.name}): ${(e as Error).message}` };
  }
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** 글자(코드 포인트) 수로 줄인다. 넘으면 가운데를 … 로 줄여 확장자가 보이게 한다. */
function shorten(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  const tail = Math.min(10, Math.floor(max / 3));
  return `${chars.slice(0, max - tail - 1).join('')}…${chars.slice(chars.length - tail).join('')}`;
}

/** 사람이 읽는 크기. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const KIND_LABEL: Record<WorkFileKind, string> = { image: 'Picture', text: 'Text file', other: 'File' };

/**
 * 그림이 아닌 파일(과 보일 그림이 없는 파일)을 화면에 보이는 카드(320×200 SVG). 파일 이름(줄임), 종류와 media type, 크기만 담는다. 글은 모두
 * XML 로 바꿔 적고 바깥을 가리키는 것이 없다. 플러그인 화면이 그림처럼 보인다. 저장하지 않고 합친 파일에도 넣지 않는다.
 */
export function fileCard(f: { fileName: string; kind: WorkFileKind; mediaType: string; bytes: number }): string {
  const name = escapeXml(shorten(f.fileName.replace(/[\u0000-\u001f\u007f]/g, ' '), 30));
  const type = escapeXml(shorten(f.mediaType.split(';')[0].trim(), 34));
  const label = KIND_LABEL[f.kind];
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">',
    '<rect x="1" y="1" width="318" height="198" rx="12" fill="#f4f5f7" stroke="#9aa3ad" stroke-width="2"/>',
    '<path d="M24 28h40l16 16v52h-56z" fill="#ffffff" stroke="#6b7682" stroke-width="2"/>',
    '<path d="M64 28v16h16" fill="none" stroke="#6b7682" stroke-width="2"/>',
    `<text x="96" y="52" font-family="sans-serif" font-size="14" fill="#4a5560">${label}</text>`,
    `<text x="96" y="76" font-family="sans-serif" font-size="12" fill="#4a5560">${type}</text>`,
    `<text x="24" y="136" font-family="sans-serif" font-size="16" font-weight="bold" fill="#1f2933">${name}</text>`,
    `<text x="24" y="164" font-family="sans-serif" font-size="13" fill="#4a5560">${escapeXml(sizeText(f.bytes))}</text>`,
    '</svg>',
  ].join('');
}
