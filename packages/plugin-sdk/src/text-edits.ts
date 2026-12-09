// 글의 일부를 정확한 글 찾아 바꾸기로 고친다(rawdev 2026-12-09). 낱말 하나를 고치려고 글 전체를 다시 보내면 토큰이 든다. 코드 편집기의
// old_string/new_string 처럼 바꿀 글을 그대로 찾아 바꾸면 줄 번호가 필요 없고, 그사이 사람이 그곳을 고쳤으면 찾기가 실패해 사람의 글을
// 덮어쓰지 않는다. 줄과 위치의 범위나 diff 조각은 AI 가 자주 틀려 쓰지 않는다. 코어의 메모와 작업 의도, 그리고 플러그인이 함께 쓴다.
// QuickJS 에서도 돌도록 문자열 메서드만 쓴다. String.replace 는 $& 같은 표시를 풀기 때문에 쓰지 않는다.

/** 고칠 곳 하나. find 는 지금 글에 있는 그대로의 글이다. all 이 없으면 한 곳에만 있어야 하고, all 이면 한 곳 이상이고 모두 바꾼다. */
export interface TextEdit {
  find: string;
  replace: string;
  all?: boolean;
}

/** 바꾼 곳 하나. index 는 edits 의 차례(0 부터), count 는 바꾼 곳의 수, snippet 은 첫 곳의 바뀐 글과 그 둘레다. */
export interface TextEditChange {
  index: number;
  count: number;
  snippet: string;
}

export type TextEditFailReason = 'not_found' | 'not_unique' | 'empty_find';

/** 고치지 못한 까닭. edit 는 실패한 edits 의 차례(0 부터), count 는 그 find 가 맞은 곳의 수(겹치는 곳도 센다)다. */
export interface TextEditsFail {
  ok: false;
  edit: number;
  reason: TextEditFailReason;
  count: number;
}

export type TextEditsResult = { ok: true; text: string; changes: TextEditChange[] } | TextEditsFail;

/** 한 번에 받는 고칠 곳의 수. */
export const TEXT_EDITS_MAX = 50;
/** 짧은 글(textSnippet)에서 바뀐 곳 앞뒤로 남기는 글자 수와 전체 글자 수의 한도. 글자는 코드 포인트로 다룬다. */
export const SNIPPET_AROUND = 30;
export const SNIPPET_MAX = 120;

/** find 가 맞는 곳의 수. "aaa" 에서 "aa" 처럼 겹쳐 맞는 곳도 센다. 어느 곳을 뜻하는지 모호하기 때문이다. */
function places(text: string, find: string): number {
  let n = 0;
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) n += 1;
  return n;
}

/**
 * 고칠 곳들을 차례대로 적용한다. 고칠 곳마다 앞의 고칠 곳을 적용한 글에서 찾는다. 하나라도 실패하면 아무것도 적용하지 않은 것으로 보고
 * 실패한 차례와 까닭을 돌려준다. all 은 왼쪽부터 겹치지 않게 맞는 곳을 모두 바꾼다.
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): TextEditsResult {
  let cur = text;
  const changes: TextEditChange[] = [];
  for (let i = 0; i < edits.length; i += 1) {
    const { find, replace, all } = edits[i];
    if (find === '') return { ok: false, edit: i, reason: 'empty_find', count: 0 };
    const first = cur.indexOf(find);
    if (first < 0) return { ok: false, edit: i, reason: 'not_found', count: 0 };
    let count = 1;
    if (all) {
      const parts = cur.split(find);
      count = parts.length - 1;
      cur = parts.join(replace);
    } else {
      const n = places(cur, find);
      if (n > 1) return { ok: false, edit: i, reason: 'not_unique', count: n };
      cur = cur.slice(0, first) + replace + cur.slice(first + find.length);
    }
    // 첫 곳 앞의 글은 바뀌지 않았으므로 바뀐 글은 first 에서 시작한다
    changes.push({ index: i, count, snippet: textSnippet(cur, first, first + replace.length) });
  }
  return { ok: true, text: cur, changes };
}

const NEWLINE = /\r\n|\r|\n/g;
const oneLine = (s: string) => s.replace(NEWLINE, '⏎');

/**
 * 글의 start~end(UTF-16 위치) 와 그 앞뒤 SNIPPET_AROUND 자를 한 줄로 보이는 짧은 글. 줄바꿈은 ⏎ 로 적는다. 잘린 쪽에는 ... 을 붙이고,
 * 가운데가 길면 앞뒤만 남기고 ... 으로 줄여 전체가 SNIPPET_MAX 자를 넘지 않는다. 지운 곳(start === end)은 그 앞뒤만 보인다.
 */
export function textSnippet(text: string, start: number, end: number = start): string {
  const before = Array.from(text.slice(0, start));
  const mid = Array.from(text.slice(start, end));
  const after = Array.from(text.slice(end));
  const head = before.slice(Math.max(0, before.length - SNIPPET_AROUND));
  const tail = after.slice(0, SNIPPET_AROUND);
  const lead = head.length < before.length ? '...' : '';
  const trail = tail.length < after.length ? '...' : '';
  const room = SNIPPET_MAX - lead.length - trail.length - head.length - tail.length;
  let middle = mid.join('');
  if (mid.length > room) {
    const keep = room - 3;
    const front = Math.ceil(keep / 2);
    middle = `${mid.slice(0, front).join('')}...${mid.slice(mid.length - (keep - front)).join('')}`;
  }
  // 이어 붙인 뒤 줄바꿈을 바꾼다. 바뀐 곳이 \r\n 사이에서 시작해도 ⏎ 하나다
  return `${lead}${oneLine(head.join('') + middle + tail.join(''))}${trail}`;
}

/**
 * 조작 입력의 edits 를 읽는다. 비지 않은 목록이고 max 개까지이며, 하나하나가 { find: 글, replace: 글, all?: 참거짓 } 이다. 모르는 칸이 있으면
 * 거절한다(old_string 같은 다른 도구의 칸 이름을 조용히 버리지 않기 위해서다). 빈 find 는 applyTextEdits 가 empty_find 로 거절한다.
 */
export function readTextEdits(value: unknown, max: number = TEXT_EDITS_MAX): { ok: true; edits: TextEdit[] } | { ok: false; message: string } {
  const shape = 'Each edit is { find, replace, all? }';
  if (!Array.isArray(value) || value.length === 0) return { ok: false, message: `edits must be a non-empty list. ${shape}` };
  if (value.length > max) return { ok: false, message: `edits takes up to ${max} edits at once. Send the rest in another operation` };
  const edits: TextEdit[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const e = value[i];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return { ok: false, message: `edits[${i}] is not an object. ${shape}` };
    const extra = Object.keys(e).filter((k) => k !== 'find' && k !== 'replace' && k !== 'all');
    if (extra.length) return { ok: false, message: `edits[${i}] has unknown fields: ${extra.join(', ')}. ${shape}` };
    const { find, replace, all } = e as Record<string, unknown>;
    if (typeof find !== 'string') return { ok: false, message: `edits[${i}].find must be text` };
    if (typeof replace !== 'string') return { ok: false, message: `edits[${i}].replace must be text. Write "" to delete the found text` };
    if (all !== undefined && typeof all !== 'boolean') return { ok: false, message: `edits[${i}].all must be true or false` };
    edits.push(all ? { find, replace, all: true } : { find, replace });
  }
  return { ok: true, edits };
}

/**
 * 실패를 AI 가 읽고 고칠 수 있는 한 문장으로 적는다. reread 는 그 글을 다시 읽는 방법이다(예: Read the memo again with read_memos).
 * 실패하면 아무것도 바뀌지 않았다는 것도 적는다.
 */
export function textEditFailText(f: TextEditsFail, reread: string): string {
  const at = `edits[${f.edit}]`;
  const earlier = f.edit === 1 ? 'edits[0]' : `edits[0] to edits[${f.edit - 1}]`;
  const order = f.edit > 0 ? ` Edits apply in order, so it was searched in the text after ${earlier}.` : '';
  switch (f.reason) {
    case 'empty_find':
      return `${at}: find is empty. Write the exact text to change in find. Nothing was changed`;
    case 'not_found':
      return `${at}: find matches no place (0 matches).${order} The text may have changed, or find is not exactly the same as the text. ${reread}, then copy the text to change exactly. Nothing was changed`;
    case 'not_unique':
      return `${at}: find matches ${f.count} places. Add more of the text around it to find so that it matches one place, or give all: true to change every place. Nothing was changed`;
  }
}
