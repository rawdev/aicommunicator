// 악보의 계산. 논리(QuickJS)와 사람의 화면이 이 파일 하나를 같이 쓴다(docs/ko/history/draft_plugin_score.md 3절).
// 악보는 마디마다 record 하나이고, abcjs 에는 마디를 이어 붙인 ABC 글을 준다. 이어 붙일 때 만드는 위치 표(map)로 그림과 소리의 음표를 마디와 성부로 잇는다.
// 여기의 함수는 모두 순수하다. abcjs 가 필요한 것은 첫 인자(A)로 받는다.
//
// 자료(doc): { score, voices: [{ id, name, clef, program, options }], bars: [{ id, parts: [{ voice, text, lyrics? }], start, end, ending, key, meter, tempo, newLine }] }
// 위치 표(map): [{ bar, voice, start, end, rest }] 의 start 와 end 는 이어 붙인 글 안의 위치다. rest 는 그 마디에 글이 없어 쉼표를 넣은 것이다.

export const ENDS = ['|', '||', '|]', ':|'];
const num = (s) => { const m = /^(\d+)\s*\/\s*(\d+)$/.exec(String(s)); return m ? Number(m[1]) / Number(m[2]) : NaN; };
/** 한 마디의 길이(온음표가 1). 박자가 없으면(none) 0. */
export const barLength = (meter) => (meter === 'C' || meter === 'C|' ? 1 : meter === 'none' ? 0 : num(String(meter).replace(/\(([\d+]+)\)/, (_, l) => String(l.split('+').reduce((a, b) => a + Number(b), 0)))));
/** 글에 적을 길이. 1/8 이 단위일 때 온음표는 8 이다. */
const units = (length, unit) => { const n = length / num(unit); if (Number.isInteger(n)) return n === 1 ? '' : String(n); for (const d of [2, 4, 8, 16]) if (Number.isInteger(n * d)) return `${n * d}/${d}`; return String(Math.round(n) || 1); };
export const restText = (meter, unit) => `z${units(barLength(meter) || 1, unit)}`;
const alias = (id, i) => (/^[A-Za-z]\w*$/.test(id) ? id : `t${i + 1}`);

/** 마디마다 그 마디에서 쓰이는 조, 박자, 빠르기. */
export function stateAt(doc) {
  let { key, meter, tempo } = doc.score;
  return doc.bars.map((b) => { key = b.key ?? key; meter = b.meter ?? meter; tempo = b.tempo ?? tempo; return { key, meter, tempo }; });
}

/**
 * 이어 붙인 ABC 글과 위치 표. opt: from 과 to(마디의 순서, to 는 들지 않는다), voices(성부 id 의 목록), plain(되풀이와 마침을 뺀다), tempo(빠르기를 바꿔 낸다).
 * 일부만 낼 때는 그곳에서 쓰이는 조와 박자를 머리글에 둔다.
 */
export function compose(doc, opt = {}) {
  const { score } = doc;
  const from = opt.from ?? 0;
  const to = Math.min(opt.to ?? doc.bars.length, doc.bars.length);
  const voices = doc.voices.map((v, i) => ({ ...v, as: alias(v.id, i) })).filter((v) => !opt.voices || opt.voices.includes(v.id));
  const states = stateAt(doc);
  const first = states[from] ?? score;
  const head = ['X:1'];
  for (const t of String(score.title ?? '').split('\n')) if (t) head.push(`T:${t}`);
  if (score.composer) head.push(`C:${score.composer}`);
  if (score.header) head.push(...score.header.split('\n').filter((l) => l.trim()));
  head.push(`M:${first.meter}`, `L:${score.unit}`);
  const tempo = opt.tempo ?? first.tempo;
  if (tempo) head.push(`Q:${tempo}`);
  const names = new Map(voices.map((v) => [v.id, v.as]));
  const layout = (score.layout ?? []).filter((t) => !/^[A-Za-z$]/.test(t) || names.has(t)).map((t) => names.get(t) ?? t).join(' ').replace(/([{[(])\s*(?:[|]\s*)?([}\])])/g, '');
  const listed = (score.layout ?? []).filter((t) => names.has(t));
  if (voices.length > 1) head.push(`%%score ${[layout, ...voices.filter((v) => !listed.includes(v.id)).map((v) => v.as)].filter(Boolean).join(' ')}`);
  for (const v of voices) head.push(`V:${v.as} clef=${v.clef || 'treble'}${v.name && voices.length > 1 ? ` name="${v.name.replace(/["\n]/g, "'")}"` : ''}${v.options ? ` ${v.options}` : ''}`);
  head.push(`K:${first.key}`);
  let abc = `${head.join('\n')}\n`;
  const map = [];
  const rows = [];
  const per = score.perLine || 4;
  for (let i = from; i < to; i += 1) { const row = rows[rows.length - 1]; if (!row || row.length >= per || doc.bars[i].newLine) rows.push([i]); else row.push(i); }
  for (const row of rows) {
    voices.forEach((v, vi) => {
      abc += `[V:${v.as}] `;
      const lyrics = [];
      row.forEach((i, at) => {
        const b = doc.bars[i];
        const next = at + 1 < row.length ? doc.bars[row[at + 1]] : null;
        if (!opt.plain) {
          if (at === 0 && b.start) abc += '|:';
          if (b.ending) abc += `${/[|:\]]$/.test(abc) && at > 0 ? '' : '['}${b.ending} `;
        }
        if (i > from) {
          if (b.key) abc += `[K:${b.key}] `;
          if (b.meter) abc += `[M:${b.meter}] `;
          if (b.tempo && vi === 0 && opt.tempo === undefined) abc += `[Q:${b.tempo}] `;
        }
        const part = b.parts.find((p) => p.voice === v.id);
        const text = part?.text || restText(states[i].meter, score.unit);
        map.push({ bar: b.id, voice: v.id, start: abc.length, end: abc.length + text.length, rest: !part?.text });
        abc += `${text} `;
        lyrics.push((part?.lyrics ?? '').split('\n'));
        const end = opt.plain ? (i === to - 1 ? '|]' : '|') : b.end;
        abc += !opt.plain && next?.start ? (end === ':|' ? '::' : '|:') : end;
        if (!(next?.ending) || opt.plain) abc += ' ';
      });
      abc += '\n';
      const verses = Math.max(...lyrics.map((l) => (l.join('') ? l.length : 0)));
      for (let k = 0; k < verses; k += 1) abc += `w: ${lyrics.map((l) => l[k] ?? '').join(' | ')}\n`;
    });
  }
  return { abc, map, rows: rows.map((r) => r.map((i) => doc.bars[i].id)), voices: voices.map((v) => v.id) };
}

// --- 글 나누기 ---

const BAR = /^(?::+\|+:+|:+\|*\]|:+\|+|\|\]|\|:+|\|\||\[\||::+|\|)/;
/**
 * 한 성부의 ABC 글을 마디로 나눈다. 마디줄, 몇 번째 마침, 마디 처음의 [K:] [M:] [Q:] 는 글에서 빼어 칸에 둔다.
 * 따옴표와 느낌표 안의 세로줄은 마디줄이 아니다. closed 는 마지막 마디가 마디줄로 끝났는지다.
 */
export function splitBars(text) {
  const out = [];
  const fresh = () => ({ text: '', start: false, end: null, ending: null });
  let cur = fresh();
  let i = 0;
  const ending = () => { const m = /^\s*\[?(\d[\d,-]*)(?![\d/])\s*/.exec(text.slice(i)); if (!m) return false; cur.ending = m[1]; i += m[0].length; return true; };
  const close = (end) => { out.push({ ...cur, text: cur.text.trim(), end }); cur = fresh(); };
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === '!' || c === '+') {
      const e = text.indexOf(c, i + 1);
      if (e > 0 && (c !== '+' || /^\+[a-z().<>]+\+/i.test(text.slice(i)))) { cur.text += text.slice(i, e + 1); i = e + 1; continue; }
    }
    if (c === '[' && /^\[[A-Za-z]:/.test(text.slice(i))) {
      const e = text.indexOf(']', i);
      const stop = e < 0 ? text.length : e + 1;
      const [k, v] = [text[i + 1], text.slice(i + 3, e < 0 ? undefined : e).trim()];
      if (!cur.text.trim() && 'KMQ'.includes(k)) cur[{ K: 'key', M: 'meter', Q: 'tempo' }[k]] = v; else cur.text += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '[' && /^\[\d/.test(text.slice(i)) && !cur.text.trim()) { if (ending()) continue; }
    const m = c === '|' || c === ':' || c === '[' ? BAR.exec(text.slice(i, i + 12)) : null;
    if (m) {
      const t = m[0];
      i += t.length;
      const begins = /:$/.test(t);
      const ends = /^:/.test(t) ? ':|' : t === '||' || t === '|]' ? t : '|';
      // 글 맨 앞이나 앞 마디줄 바로 뒤의 마디줄은 마디를 만들지 않는다
      if (cur.text.trim() || cur.key || cur.meter) close(ends);
      else if (out.length && ends !== '|') out[out.length - 1].end = ends;
      if (begins) cur.start = true;
      ending();
      continue;
    }
    cur.text += c === '\n' ? ' ' : c;
    i += 1;
  }
  if (cur.text.trim()) close(null);
  return out;
}

/** 가사 한 절을 마디로 나눈다. 세로줄이 마디를 나눈다. */
export const splitLyrics = (text) => String(text).split('|').map((x) => x.trim());

/**
 * 사람이 준 ABC 글 전체를 자료로 나눈다. 가사는 abcjs 가 붙인 대로 마디에 나눠 담는다. left 는 담지 못하고 뺀 것의 목록이다.
 * 돌려주는 voices 의 id 는 ABC 의 성부 이름이고, 부르는 쪽이 새 id 로 바꾼다.
 */
export function readAbc(A, abc) {
  const tunes = abc.split(/^X:/m);
  const left = [];
  if (tunes.length > 2) left.push(`${tunes.length - 2} more tunes in the same text`);
  const lines = (tunes.length > 1 ? `X:${tunes[1]}` : abc).split(/\r?\n/);
  const score = { title: '', composer: '', key: 'C', meter: '4/4', unit: '', tempo: '', perLine: 4, layout: [], header: '' };
  const header = [];
  const titles = [];
  const voices = [];
  const by = new Map();
  const voice = (id, rest = '') => {
    let v = by.get(id);
    if (!v) { v = { id, name: '', clef: '', program: 0, options: '', music: '', rows: [] }; by.set(id, v); voices.push(v); }
    let more = rest;
    more = more.replace(/\b(?:name|nm)=("([^"]*)"|\S+)/, (_, w, q) => { v.name = q ?? w; return ''; });
    more = more.replace(/\bclef=("([^"]*)"|\S+)/, (_, w, q) => { v.clef = q ?? w; return ''; });
    more = more.replace(/(^|\s)(treble|bass|alto|tenor|perc)([+-]8)?(?=\s|$)/, (_, s, w, o) => { v.clef = w + (o ?? ''); return ' '; }).trim();
    if (more) v.options = more;
    return v;
  };
  let body = false;
  let now = null;
  for (const raw of lines) {
    const l = /^%%/.test(raw) ? raw.trimEnd() : raw.replace(/(^|[^\\])%.*$/, '$1').trimEnd();
    if (!l.trim()) { if (body) break; continue; }
    let m;
    if ((m = /^V:\s*(\S+)\s*(.*)$/.exec(l))) { now = voice(m[1], m[2]); continue; }
    if ((m = /^%%(?:score|staves)\s+(.*)$/.exec(l))) { score.layout = m[1].match(/[{}[\]()|]|[^\s{}[\]()|]+/g) ?? []; continue; }
    if (!body) {
      if ((m = /^([A-Za-z]):\s*(.*)$/.exec(l))) {
        const [, k, v] = m;
        if (k === 'X') continue;
        if (k === 'T') titles.push(v);
        else if (k === 'C') score.composer = score.composer ? `${score.composer}, ${v}` : v;
        else if (k === 'M') score.meter = v.trim();
        else if (k === 'L') score.unit = v.trim();
        else if (k === 'Q') score.tempo = v.trim();
        else if (k === 'K') { score.key = v.trim() || 'C'; body = true; } else header.push(l);
      } else if (/^%%/.test(l)) header.push(l); else left.push(`the header line ${JSON.stringify(l.slice(0, 40))}`);
      continue;
    }
    if (/^w:/.test(l)) continue;
    if ((m = /^\[V:\s*([^\]\s]+)\s*([^\]]*)\](.*)$/.exec(l))) { now = voice(m[1], m[2]); m = m[3]; } else if ((m = /^([KMQ]):\s*(.*)$/.exec(l))) { (now ?? voice('1')).music += ` [${m[1]}:${m[2]}] `; continue; } else if (/^[A-Za-z]:/.test(l) || /^%%/.test(l)) { left.push(`the line ${JSON.stringify(l.slice(0, 40))} inside the music`); continue; } else m = l;
    now ??= voice('1');
    now.music += ` ${m.replace(/[\\$]$/, '')} `;
  }
  if (!score.unit) score.unit = barLength(score.meter) && barLength(score.meter) < 0.75 ? '1/16' : '1/8';
  // 조 칸에 적힌 음자리표는 성부로 옮긴다
  score.key = score.key.replace(/\s*\bclef=(\S+)/, (_, c) => { for (const v of voices) v.clef ||= c; return ''; }).replace(/\s+(treble|bass|alto|tenor)\b.*$/, (_, c) => { for (const v of voices) v.clef ||= c; return ''; }).trim() || 'C';
  score.title = titles.join('\n');
  score.header = header.join('\n');
  for (const v of voices) v.rows = splitBars(v.music);
  const used = voices.filter((v) => v.rows.length);
  const n = Math.max(0, ...used.map((v) => v.rows.length));
  const bars = Array.from({ length: n }, (_, i) => {
    const rows = used.map((v) => v.rows[i]).filter(Boolean);
    const pick = (k) => rows.map((r) => r[k]).find((x) => x) ?? null;
    return { parts: used.map((v) => ({ voice: v.id, text: v.rows[i]?.text ?? '' })), start: rows.some((r) => r.start), end: pick('end') ?? '|', ending: pick('ending'), key: pick('key'), meter: pick('meter'), tempo: pick('tempo'), newLine: false };
  });
  // 가사는 abcjs 의 규칙으로 붙인 것을 읽는다
  const clean = `X:1\n${lines.filter((l) => !/^X:/.test(l)).join('\n')}`;
  // 가사가 없으면 읽지 않는다(긴 곡에서 시간이 든다)
  const tune = /^w:/m.test(clean) ? A.parseOnly(clean)[0] : null;
  const at = new Map();
  for (const line of tune?.lines ?? []) {
    let k = 0;
    for (const staff of line.staff ?? []) for (const els of staff.voices) {
      const v = used[k]; k += 1;
      if (!v) continue;
      const s = at.get(v.id) ?? { i: 0, notes: 0 };
      at.set(v.id, s);
      for (const e of els) {
        if (e.el_type === 'bar') { if (s.notes) { s.i += 1; s.notes = 0; } } else if (e.el_type === 'note') {
          s.notes += 1;
          const part = bars[s.i]?.parts.find((p) => p.voice === v.id);
          if (!part || e.rest) continue;
          part.words ??= [];
          (e.lyric ?? []).forEach((w, verse) => { (part.words[verse] ??= { before: part.sung ?? 0, words: [] }).words.push(w.syllable === '' ? (w.divider === '_' ? '_' : '*') : `${w.syllable.replace(/[\s\u00a0]/g, '~')}${w.divider === '-' ? '-' : w.divider === '_' ? '_' : ''}`); });
          part.sung = (part.sung ?? 0) + 1;
        }
      }
    }
  }
  for (const b of bars) for (const p of b.parts) {
    if (p.words?.length) { const t = p.words.map((w) => (w ? [...Array(w.before).fill('*'), ...w.words].join(' ').replace(/- /g, '-').replace(/ _/g, '_') : '')).map((s) => (/^[*\s]*$/.test(s) ? '' : s)); if (t.join('')) p.lyrics = t.join('\n').replace(/\n+$/, ''); }
    delete p.words;
    delete p.sung;
  }
  return { score, voices: used.map(({ id, name, clef, program, options }) => ({ id, name, clef: clef || 'treble', program, options })), bars, left };
}

// --- abcjs 가 읽은 것에서 ---

/** 위치가 드는 마디와 성부. 음표의 글 범위는 앞 빈칸부터 시작하므로 빈칸을 뺀 첫 글자로 찾는다. */
export function cellAt(abc, map, start) {
  let s = start;
  while (/\s/.test(abc[s] ?? '')) s += 1;
  let [a, b] = [0, map.length - 1];
  while (a <= b) { const m = (a + b) >> 1; if (s < map[m].start) b = m - 1; else if (s >= map[m].end) a = m + 1; else return { cell: map[m], from: s - map[m].start }; }
  return null;
}

/** 읽은 악보의 음표(쉼표 포함)를 차례로 준다. */
export function notesOf(tune, composed) {
  const out = [];
  tune.lines.forEach((line, l) => (line.staff ?? []).forEach((staff, s) => staff.voices.forEach((els, v) => {
    let times = 1;
    for (const e of els) {
      if (e.el_type !== 'note') continue;
      if (e.startTriplet) times = e.tripletMultiplier ?? 1;
      const hit = cellAt(composed.abc, composed.map, e.startChar);
      // 겹친 성부(&)를 채우는 쉼표는 마디줄에 놓인다
      if (hit) { const raw = composed.abc.slice(hit.cell.start + hit.from, Math.min(e.endChar, hit.cell.end)); out.push({ el: e, line: l, staff: s, layer: v, cell: hit.cell, from: hit.from, to: hit.from + raw.trimEnd().length, text: raw.trimEnd(), length: e.duration * times }); }
      if (e.endTriplet) times = 1;
    }
  })));
  return out;
}

/** 마디마다, 성부마다의 길이와 노래할 수 있는 음의 수. 열쇠는 "마디 성부" 다. */
export function measure(notes) {
  const by = new Map();
  for (const n of notes) {
    const k = `${n.cell.bar} ${n.cell.voice}`;
    const c = by.get(k) ?? { layers: new Map(), sung: 0 };
    by.set(k, c);
    const layer = `${n.staff} ${n.layer}`;
    c.layers.set(layer, (c.layers.get(layer) ?? 0) + n.length);
    if (!n.el.rest && c.layers.size === 1) c.sung += 1;
  }
  return new Map([...by].map(([k, c]) => [k, { length: Math.max(...c.layers.values()), sung: c.sung }]));
}

/** abcjs 의 경고. 글에 섞인 HTML 은 버리고 위치만 쓴다. */
export function warningsOf(tune, composed) {
  const starts = [0];
  for (let i = composed.abc.indexOf('\n'); i >= 0; i = composed.abc.indexOf('\n', i + 1)) starts.push(i + 1);
  const out = [];
  for (const w of tune.warnings ?? []) {
    const m = /Line:(\d+):(\d+):\s*([^:<]*)/.exec(w);
    if (!m) continue;
    const pos = (starts[Number(m[1]) - 1] ?? 0) + Number(m[2]);
    const hit = cellAt(composed.abc, composed.map, pos) ?? cellAt(composed.abc, composed.map, pos - 1);
    out.push({ cell: hit?.cell ?? null, what: m[3].trim().replace(/\s+/g, ' '), at: hit ? composed.abc.slice(hit.cell.start, hit.cell.end).slice(Math.max(0, hit.from), hit.from + 12) : '' });
  }
  return out;
}

/**
 * 그린 악보에서 마디 칸의 네모(abcjs 의 그림 좌표). 마디줄의 자리로 정한다. 사람이 마디의 빈 곳을 누른 것과, 고른 마디의 바탕과, 마디 번호의 자리에 쓴다.
 * 한 보표에 성부가 둘이면 두 칸이 같은 네모를 가진다.
 */
export function cellBoxes(tune, composed) {
  const out = [];
  tune.lines.forEach((line, l) => (line.staff ?? []).forEach((staff, s) => {
    const g = line.staffGroup?.staffs?.[s];
    if (!g) return;
    staff.voices.forEach((els, layer) => {
      let left = null;
      let cell = null;
      for (const e of els) {
        if (e.el_type === 'note') { const hit = cellAt(composed.abc, composed.map, e.startChar); if (hit && e.abselem) { cell ??= hit.cell; left ??= e.abselem.x - 12; } } else if (e.el_type === 'bar' && e.abselem) {
          if (cell) out.push({ bar: cell.bar, voice: cell.voice, line: l, staff: s, layer, x0: left, x1: e.abselem.x + e.abselem.w / 2, y0: g.topLine, y1: g.bottomLine });
          if (cell || left !== null) left = e.abselem.x + e.abselem.w;
          cell = null;
        }
      }
    });
  }));
  return out;
}

/**
 * 소리낼 음의 목록. 시각은 초다. 코드 기호의 자동 반주는 넣지 않는다.
 * { notes: [{ t, d, pitch, velocity, bar, voice, from }], length }
 */
export function soundOf(tune, composed) {
  const a = tune.setUpAudio({ chordsOff: true });
  // 시각은 온음표가 1 인 길이다. 빠르기는 4분음표의 수로 온다
  const second = 240 / (a.tempo || 120);
  const notes = [];
  for (const track of a.tracks) {
    const here = [];
    for (const e of track) {
      if (e.cmd !== 'note') continue;
      const hit = typeof e.startChar === 'number' ? cellAt(composed.abc, composed.map, e.startChar) : null;
      here.push({ t: e.start * second, d: Math.max(0.03, e.duration * second - (e.gap || 0)), pitch: e.pitch, velocity: (e.volume ?? 95) / 127, bar: hit?.cell.bar ?? null, voice: hit?.cell.voice ?? null, from: hit?.from ?? -1 });
    }
    // 꾸밈음과 떨림의 음에는 글의 위치가 없다. 같은 줄의 다른 음에서 성부를 안다
    const voice = here.find((n) => n.voice)?.voice ?? null;
    for (const n of here) notes.push({ ...n, voice: n.voice ?? voice });
  }
  notes.sort((x, y) => x.t - y.t);
  return { notes, length: notes.reduce((n, e) => Math.max(n, e.t + e.d), 0) };
}
