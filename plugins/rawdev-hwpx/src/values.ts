// Reading input and rejecting it with sentences the AI can act on, the limits, and small text helpers.
import type { CallContext } from '@aic/plugin-sdk';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY' | 'RESOURCE_LIMIT',
    message: string,
  ) {
    super(message);
  }
}
export const bad = (message: string) => new Reject('INVALID_INPUT', message);

/**
 * Limits. The logic runs in a runner that stops a call after 10 seconds and gives back at most 8 MB, every call
 * gets all records, and the core takes a request of at most 8 MB, so a work cannot hold a document of any size.
 * modelBytes is the size of what the screen sends when it opens a file (doc.load), in UTF-8. readChars is how
 * much text one read_concept gives without a scope.
 */
export const LIMIT = {
  paragraphs: 20_000,
  records: 60_000,
  text: 2_000_000,
  modelBytes: 7_000_000,
  paraText: 20_000,
  lines: 200,
  replaced: 5_000,
  readChars: 60_000,
  scopeChars: 200_000,
  outputs: 100,
  borderFills: 10_000,
  /** Paragraph formats, character formats, numberings and bullets that the screen draws, each. */
  looks: 10_000,
  fonts: 1_000,
  name: 200,
  /** Characters of the XML of one src.set or src.patch, with the header definitions it adds, and of one paragraph's source. */
  srcChars: 1_000_000,
  /** Characters one read_concept of sources (src: scopes) gives. */
  srcRead: 400_000,
  /** Header definitions one src.set adds, and edits one src.patch makes. */
  srcItems: 200,
};

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const q = (s: string) => JSON.stringify(s);
export const got = (v: unknown) => { const t = v === undefined ? 'nothing' : JSON.stringify(v) ?? String(v); return t.length > 120 ? `${t.slice(0, 120)}...` : t; };
/** A number with commas, the same in Node and in the runner (toLocaleString is not the same everywhere). */
export const num = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const many = (n: number, what: string, whats = `${what}s`) => `${num(n)} ${n === 1 ? what : whats}`;
export const some = (l: string[], max = 20) => (l.length > max ? `${l.slice(0, max).join(', ')} and ${l.length - max} more` : l.join(', '));
/** A short quote of a text for summaries. */
export const cut = (s: string, max = 60) => { const t = s.replace(/\n/g, ' ').replace(/\t/g, ' '); return q([...t].length > max ? `${[...t].slice(0, max).join('')}...` : t); };

export function onlyKeys(v: Record<string, unknown>, keys: string[], what: string) {
  const other = Object.keys(v).filter((k) => !keys.includes(k));
  if (other.length) throw bad(`${what} does not take ${other.join(', ')}. It takes: ${keys.join(', ')}`);
}

/** Marks that read_concept writes into text: formats, objects, line breaks and tabs. */
export const MARK = /\u27e6([^\u27e7]*)\u27e7/g;

/**
 * Text for a paragraph. ⟦br⟧ and ⟦tab⟧, as read_concept writes them, become a line break and a tab. Other ⟦⟧
 * marks are refused: they show formats and objects and are not text.
 */
export function textInput(v: unknown, what: string, ctx: CallContext | null, max = LIMIT.paraText): string {
  if (typeof v !== 'string') throw bad(`${what} is text. Got: ${got(v)}`);
  let t = v.replace(/\r\n?/g, '\n');
  t = t.replace(MARK, (all, inner: string) => {
    const k = inner.trim().toLowerCase();
    if (k === 'br') return '\n';
    if (k === 'tab') return '\t';
    throw bad(`${what} holds the mark ${all}. Leave it out: marks in ⟦ ⟧ show formats and objects, which stay as they are. Use text.format to change a format`);
  });
  if (/[\u27e6\u27e7]/.test(t)) throw bad(`${what} holds ⟦ or ⟧ that does not close a mark. Leave out the marks of read_concept`);
  const ctl = /[\u0000-\u0008\u000b-\u001f\u007f\ufffe\uffff]/.exec(t);
  if (ctl) throw bad(`${what} holds the control character U+${ctl[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}. Use \\n for a line break and \\t for a tab`);
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(t)) throw bad(`${what} holds a broken character (a lone surrogate)`);
  if (t.length > max) throw bad(`${what} is at most ${num(max)} characters (got ${num(t.length)}). Split it into paragraphs`);
  if (ctx?.tempNames.includes(t)) throw bad(`${what} cannot be the same as a temporary name of this request`);
  return t;
}

/** One record id, or a list of them. */
export function idsInput(v: unknown, what: string, max = 1000): string[] {
  const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
  if (!list || !list.length || list.some((x) => typeof x !== 'string' || !x)) throw bad(`${what} is an id such as "pa3", or a list of ids. Got: ${got(v)}`);
  if (list.length > max) throw bad(`${what} takes at most ${max} ids (got ${list.length})`);
  return [...new Set(list as string[])];
}
