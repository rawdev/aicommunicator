// html-script.js 의 타입. 빌드와 시험이 node 에서 쓴다(논리에 묶지 않는다).

/** 고정 스크립트의 원본 하나. file 의 "// region:begin" 부터 "// region:end" 앞까지. */
export interface HtmlScriptPart {
  file: string | URL;
  region: string;
}
export interface HtmlScriptSpec {
  parts: HtmlScriptPart[];
  /** 스크립트의 마지막 문장. 예: "htmlViewParts(document, window, 'aic.mindmap', mmViewerStart);" */
  start: string;
}

/** 파일의 표시 사이 글. */
export function htmlRegion(file: string | URL, name: string): string;
/** 표시 사이 글들과 마지막 문장으로 고정 스크립트를 만든다. */
export function htmlScript(regions: string[], start: string): string;
/** 고정 스크립트, 그 sha256(base64), 플러그인의 소스 파일에 적을 글. */
export function makeHtmlScript(spec: HtmlScriptSpec): { script: string; hash: string; source: string };
/** 소스 파일을 쓴다. 이미 같으면 쓰지 않고 false. */
export function writeHtmlScript(out: string | URL, spec: HtmlScriptSpec): boolean;
