// 노트의 글 블록 한 문단을 읽는 작은 인라인 Markdown(굵게, 기울임, 코드, 링크 글자, $...$ 수식, 역슬래시 이스케이프). 논리와 화면이 같은 파일을
// 쓴다. 모든 조각이 원문의 글자 위치(s, e: UTF-16, e 는 끝 다음)를 지녀서, 화면은 사람이 끌어 고른 글자를 원문의 범위로 옮기고 첨삭의 범위를
// 그린 글 위에 칠한다(note-plugin-design 3절). 타입 없는 보통 JavaScript 이고 시각, 난수, 전역 상태를 쓰지 않는다.

/** 이스케이프할 수 있는 글자. CommonMark 의 ASCII 문장 부호다. */
const NI_PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

/**
 * 조각 하나.
 * - { t: 'text', s, e, v }: 글. 이스케이프(\*)는 따로 한 조각이고 v 는 보이는 글자 하나다(원문은 두 글자).
 * - { t: 'strong' | 'em', s, e, c, inner }: 굵게, 기울임. c 는 표시 글자(** 나 _), inner 는 안의 조각들이다.
 * - { t: 'code', s, e, v }: 인라인 코드. v 는 안의 글이다.
 * - { t: 'math', s, e, tex }: $...$ 수식. tex 의 원문 위치는 s + 1 부터다.
 * - { t: 'link', s, e, inner, href }: [글](주소). 화면은 링크를 열지 않는다.
 * - { t: 'br', s, e }: 줄 바꿈 하나.
 */
function niParse(text, from, to, out) {
  let i = from;
  let run = from;
  const flush = (end) => {
    if (end > run) out.push({ t: 'text', s: run, e: end, v: text.slice(run, end) });
  };
  const wordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  while (i < to) {
    const c = text[i];
    if (c === '\\' && i + 1 < to && NI_PUNCT.includes(text[i + 1])) {
      flush(i);
      out.push({ t: 'text', s: i, e: i + 2, v: text[i + 1] });
      i += 2;
      run = i;
      continue;
    }
    if (c === '\n') {
      flush(i);
      out.push({ t: 'br', s: i, e: i + 1 });
      i += 1;
      run = i;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (text[i + n] === '`' && i + n < to) n += 1;
      const tick = '`'.repeat(n);
      let at = text.indexOf(tick, i + n);
      // 닫는 표시는 같은 수의 ` 이어야 한다(더 긴 줄은 건너뛴다)
      while (at >= 0 && at + n <= to && text[at + n] === '`') {
        let k = at;
        while (text[k] === '`') k += 1;
        at = text.indexOf(tick, k);
      }
      if (at >= 0 && at + n <= to && at > i + n) {
        flush(i);
        out.push({ t: 'code', s: i, e: at + n, v: text.slice(i + n, at) });
        i = at + n;
        run = i;
        continue;
      }
      i += n;
      continue;
    }
    if (c === '$') {
      // $ 다음이 빈칸이 아니고, 닫는 $ 앞이 빈칸이 아니며, 그 뒤가 숫자가 아니면 수식이다($5 and $6 같은 값은 글로 둔다)
      if (i + 1 < to && !/\s/.test(text[i + 1]) && text[i + 1] !== '$') {
        let k = i + 1;
        let end = -1;
        while (k < to) {
          if (text[k] === '\\') { k += 2; continue; }
          if (text[k] === '\n') break;
          if (text[k] === '$') {
            if (!/\s/.test(text[k - 1]) && !/[0-9]/.test(text[k + 1] ?? '')) end = k;
            break;
          }
          k += 1;
        }
        if (end > i + 1) {
          flush(i);
          out.push({ t: 'math', s: i, e: end + 1, tex: text.slice(i + 1, end) });
          i = end + 1;
          run = i;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (c === '*' || c === '_') {
      const two = text[i + 1] === c && i + 1 < to;
      const mark = two ? c + c : c;
      const n = mark.length;
      const after = text[i + n];
      const before = i > 0 ? text[i - 1] : undefined;
      // 여는 표시: 뒤가 빈칸이 아니고, _ 는 낱말 안에서 열지 않는다
      const opens = after !== undefined && i + n < to && !/\s/.test(after) && after !== c && !(c === '_' && wordChar(before));
      if (opens) {
        let k = i + n;
        let end = -1;
        while (k < to) {
          if (text[k] === '\\') { k += 2; continue; }
          if (text[k] === '`') {
            // 코드 안의 표시는 닫는 표시가 아니다
            let m = 1;
            while (text[k + m] === '`') m += 1;
            const at = text.indexOf('`'.repeat(m), k + m);
            k = at >= 0 && at < to ? at + m : k + m;
            continue;
          }
          if (text.startsWith(mark, k) && k > i + n && !/\s/.test(text[k - 1]) && (n === 2 || text[k + 1] !== c) && !(c === '_' && wordChar(text[k + n]))) {
            end = k;
            break;
          }
          if (n === 1 && text.startsWith(c + c, k)) { k += 2; continue; }
          k += 1;
        }
        if (end > 0) {
          flush(i);
          const inner = [];
          niParse(text, i + n, end, inner);
          out.push({ t: n === 2 ? 'strong' : 'em', s: i, e: end + n, c: mark, inner });
          i = end + n;
          run = i;
          continue;
        }
      }
      i += n;
      continue;
    }
    if (c === '[') {
      // [글](주소). 글 안의 [ ] 는 짝을 맞춘다. 주소에는 빈칸이 없다
      let depth = 0;
      let k = i;
      let close = -1;
      while (k < to) {
        if (text[k] === '\\') { k += 2; continue; }
        if (text[k] === '[') depth += 1;
        else if (text[k] === ']') {
          depth -= 1;
          if (depth === 0) { close = k; break; }
        } else if (text[k] === '\n') break;
        k += 1;
      }
      if (close > i + 1 && text[close + 1] === '(') {
        // 주소 안의 짝이 맞는 괄호는 주소에 넣는다(CommonMark 와 같다). 예: [집합](wiki/Set_(mathematics))
        let end = -1;
        for (let k2 = close + 2, open = 0; k2 < to; k2 += 1) {
          if (text[k2] === '(') open += 1;
          else if (text[k2] === ')') {
            if (open === 0) { end = k2; break; }
            open -= 1;
          }
        }
        const href = end >= 0 && end < to ? text.slice(close + 2, end) : null;
        if (href !== null && href.length > 0 && !/\s/.test(href)) {
          flush(i);
          const inner = [];
          niParse(text, i + 1, close, inner);
          out.push({ t: 'link', s: i, e: end + 1, inner, href });
          i = end + 1;
          run = i;
          continue;
        }
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  flush(to);
  return out;
}

/** 문단의 글을 조각들로. */
function noteInline(text) {
  return niParse(String(text), 0, String(text).length, []);
}

/** 조각들이 보이는 글. 수식은 $...$ 원문, 코드는 안의 글이다. */
function noteInlinePlain(tokens) {
  let out = '';
  for (const k of tokens) {
    if (k.t === 'text') out += k.v;
    else if (k.t === 'br') out += '\n';
    else if (k.t === 'code') out += k.v;
    else if (k.t === 'math') out += `$${k.tex}$`;
    else out += noteInlinePlain(k.inner);
  }
  return out;
}

/** 글의 수식들. { s, e, tex }. */
function noteInlineMath(tokens, out = []) {
  for (const k of tokens) {
    if (k.t === 'math') out.push({ s: k.s, e: k.e, tex: k.tex });
    else if (k.inner) noteInlineMath(k.inner, out);
  }
  return out;
}

/**
 * 원문 범위 [from, to) 를 끊지 않게 넓힌다. 수식, 코드, 이스케이프는 쪼개지 않는다. 사람이 그린 글에서 고른 범위가 수식의 반쯤에 걸쳐도
 * 원문으로는 수식 전체가 된다.
 */
function noteInlineWiden(tokens, from, to) {
  let a = from;
  let b = to;
  const walk = (list) => {
    for (const k of list) {
      if (k.inner) { walk(k.inner); continue; }
      const atomic = k.t === 'math' || k.t === 'code' || (k.t === 'text' && k.e - k.s !== k.v.length);
      if (!atomic) continue;
      if (a > k.s && a < k.e) a = k.s;
      if (b > k.s && b < k.e) b = k.e;
    }
  };
  walk(tokens);
  return [a, b];
}

export { NI_PUNCT, noteInline, noteInlinePlain, noteInlineMath, noteInlineWiden };
