// links.js 의 타입. 그리는 일은 links.js 에 있다.

/** 링크의 대상이 있는 한 화면. record 를 주고 읽었을 때만 scopeLabel, text, chars 가 있다. */
export interface LinksScreen {
  instance: string;
  title: string;
  plugin: string;
  targets: string[];
  removed?: true;
  scopeLabel?: string;
  text?: string;
  chars?: number;
  error?: string;
}

/** 화면의 record 에서 나가는 링크 하나. */
export interface LinksLink {
  id: string;
  label?: string;
  from: string;
  screens: LinksScreen[];
  deleted: Array<{ id: string; type: string }>;
  large?: true;
}

/** 호스트의 readLinks 답. */
export interface LinksRead {
  ok?: boolean;
  base: string;
  instance: string | null;
  record: string | null;
  links: LinksLink[];
  total: number;
  maxChars?: number;
}

export type LinksWordKey = 'link' | 'record' | 'records' | 'deleted' | 'large' | 'failed' | 'removed' | 'reading' | 'show' | 'hide';
export type LinksWordSet = Record<LinksWordKey, string>;

/** 최소한의 DOM. 브라우저의 document 를 그대로 준다. */
export interface LinksDoc {
  createElement(tag: string): any;
  head?: { append(n: unknown): void } | null;
  querySelector?(sel: string): unknown;
}

export const LINKS_WORDS: LinksWordSet;
export const LINKS_CSS: string;
export function linksFill(text: string, vars?: Record<string, unknown>): string;
export function linksWords(words?: Partial<LinksWordSet> | null): LinksWordSet;
export function linksByRecord(read: LinksRead | null | undefined): Map<string, LinksLink[]>;
export function linksTargetCount(link: LinksLink): number;
export function linksCountLine(link: LinksLink, words?: Partial<LinksWordSet> | null): string;
export function linksStyle(doc: LinksDoc): void;
export function linksBlock(doc: LinksDoc, link: LinksLink, opts?: { open?: boolean; detail?: LinksLink | null; words?: Partial<LinksWordSet> | null; onToggle?: () => void }): any;
