// 스토리 목록의 상태와 조작. 시험용 시제품이라 011 의 합치기와 기준 revision 은 뺐다.
// 사람의 변경은 AI 의 다음 응답에 함께 전하고, 그 변경을 모른 채 같은 줄을 고치는 요청은 거절한다.
import fs from 'node:fs';
import path from 'node:path';

const MARK = /\[([^\]]*)\](?:\((\$?[^)\s]+)\))?/g;

export class OpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function emptyState() {
  return {
    nodes: {}, rels: {}, facts: [], scenes: [], rows: {}, lines: {}, memos: {},
    cnt: { n: 0, r: 0, f: 0, s: 0, l: 0, m: 0, g: 0, a: 0 }, rev: 1,
  };
}

function sampleState() {
  const s = emptyState();
  const c = new Core(null, s);
  c.apply('ai', [
    { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
    { op: 'node.add', as: '$냇가', input: { name: '냇가', kind: '장소' } },
    { op: 'node.add', as: '$영희', input: { name: '영희', kind: '인물' } },
    { op: 'node.add', as: '$서울역', input: { name: '서울역', kind: '장소' } },
    { op: 'relation.add', input: { a: '$철수', b: '$영희', name: '연관 있다' } },
    { op: 'relation.add', input: { a: '$철수', b: '$냇가', name: '연관 있다' } },
    { op: 'row.add', as: '$f1', input: { list: 'fact', after: null, lines: ['열 살 여름, [철수]($철수)는 [냇가]($냇가)에서 혼자 놀았다'] } },
    { op: 'row.add', input: { list: 'fact', after: '$f1', lines: ['스무 살 봄, [철수]($철수)는 [서울역]($서울역)에서 [영희]($영희)를 다시 만났다'] } },
    { op: 'row.add', as: '$s1', input: { list: 'scene', after: null, lines: ['[서울역]($서울역) 앞에서 기다리는 [철수]($철수)'] } },
    { op: 'row.add', as: '$s2', input: { list: 'scene', after: '$s1', lines: ['[영희]($영희)가 도착한다'] } },
    { op: 'row.add', input: { list: 'scene', after: '$s2', lines: ['열 살 여름의 [냇가]($냇가)', '[장면 1]($s1) 에서 떠올린다'] } },
  ]);
  c.state.rev = 1;
  return c.state;
}

export class Core {
  constructor(dir, initial) {
    this.dir = dir;
    this.state = initial || emptyState();
    this.humanPending = [];   // AI 가 아직 받지 못한 사람의 변경
    this.humanIds = new Set();
    this.latestAi = new Set(); // AI 의 가장 최근 변경
    this.sinceHuman = new Set(); // 사람이 마지막으로 조작한 뒤 AI 가 바꾼 것
    this.removed = [];        // 사람이 마지막으로 조작한 뒤 AI 가 지운 것
    this.artifacts = [];
    this.gens = {};
    this.selection = null;
    this.feed = [];
    this.snaps = {};
    this.listeners = new Set();
    if (dir) this.load();
    this.snaps[this.state.rev] = this.clone();
  }

  // 저장
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    const p = path.join(this.dir, 'state.json');
    if (!fs.existsSync(p)) return;
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    this.state = d.state;
    this.artifacts = d.artifacts || [];
    this.feed = d.feed || [];
    this.selection = d.selection || null;
  }

  persist(entry) {
    if (!this.dir) return;
    fs.writeFileSync(path.join(this.dir, 'state.json'), JSON.stringify({
      state: this.state, artifacts: this.artifacts, feed: this.feed, selection: this.selection,
    }));
    if (entry) fs.appendFileSync(path.join(this.dir, 'history.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  }

  notify() {
    for (const f of this.listeners) f(this.state.rev);
  }

  clone() {
    return JSON.parse(JSON.stringify(this.state));
  }

  reset(kind) {
    this.state = kind === 'sample' ? sampleState() : emptyState();
    this.humanPending = [];
    this.humanIds = new Set();
    this.latestAi = new Set();
    this.sinceHuman = new Set();
    this.removed = [];
    this.artifacts = [];
    this.gens = {};
    this.selection = null;
    this.feed = [];
    this.snaps = { [this.state.rev]: this.clone() };
    this.persist({ who: 'human', what: 'reset', kind });
    this.notify();
  }

  // 글 속 표시
  newId(p) {
    this.state.cnt[p] += 1;
    return `${p}${this.state.cnt[p]}`;
  }

  res(i, tmp) {
    if (typeof i === 'string' && i.startsWith('$')) {
      if (!(i in tmp)) throw new OpError('INVALID_INPUT', `임시 이름 ${i} 를 모른다`);
      return tmp[i];
    }
    return i;
  }

  parse(text, tmp, who) {
    const s = this.state;
    const out = [];
    let pos = 0;
    for (const m of text.matchAll(MARK)) {
      if (m.index > pos) out.push(text.slice(pos, m.index));
      const label = m[1];
      if (!m[2]) {
        // 사람은 [철수] 처럼 이름만 써도 된다. AI 는 id 를 쓴다.
        if (who === 'human') {
          let id = Object.keys(s.nodes).find((k) => s.nodes[k].name === label);
          if (!id) {
            id = this.newId('n');
            s.nodes[id] = { name: label, kind: '', note: '' };
            this.touch(who, id);
          }
          out.push({ n: id });
        } else {
          out.push(m[0]);
        }
      } else {
        const i = this.res(m[2], tmp);
        if (s.nodes[i]) out.push(label === s.nodes[i].name ? { n: i } : { n: i, t: label });
        else if (s.rows[i]) out.push({ r: i });
        else throw new OpError('TARGET_NOT_FOUND', `글 속 표시 ${i} 를 찾을 수 없다`);
      }
      pos = m.index + m[0].length;
    }
    if (pos < text.length) out.push(text.slice(pos));
    return out;
  }

  rowLabel(r) {
    const k = this.state.scenes.indexOf(r);
    return k >= 0 ? `장면 ${k + 1}` : '사실';
  }

  segText(g, mode) {
    if (typeof g === 'string') return g;
    if (g.n) {
      const nm = g.t ?? this.state.nodes[g.n]?.name ?? '?';
      return mode === 'plain' ? nm : `[${nm}](${g.n})`;
    }
    const lab = this.rowLabel(g.r);
    return mode === 'plain' ? lab : `[${lab}](${g.r})`;
  }

  text(segs, mode) {
    return segs.map((g) => this.segText(g, mode)).join('');
  }

  // 사람이 고칠 때 보는 글. 이름은 [철수] 로 보인다.
  editText(segs) {
    return segs.map((g) => {
      if (typeof g === 'string') return g;
      if (g.n) return g.t ? `[${g.t}](${g.n})` : `[${this.state.nodes[g.n]?.name ?? '?'}]`;
      return `[${this.rowLabel(g.r)}](${g.r})`;
    }).join('');
  }

  plainify(id) {
    const s = this.state;
    for (const o of [...Object.values(s.lines), ...Object.values(s.memos)]) {
      o.segs = o.segs.map((g) => (typeof g === 'object' && (g.n === id || g.r === id) ? this.segText(g, 'plain') : g));
    }
  }

  // 조작
  need(inp, k) {
    if (inp[k] === undefined) throw new OpError('INVALID_INPUT', `${k} 가 없다`);
    return inp[k];
  }

  has(table, i) {
    if (!table[i]) throw new OpError('TARGET_NOT_FOUND', `${i} 를 찾을 수 없다`);
  }

  place(list, after, i) {
    if (after === null || after === undefined) list.unshift(i);
    else {
      const k = list.indexOf(after);
      if (k < 0) throw new OpError('TARGET_NOT_FOUND', `앞 줄 ${after} 를 찾을 수 없다`);
      list.splice(k + 1, 0, i);
    }
  }

  touch(who, ...ids) {
    for (const i of ids) this.touched.add(i);
  }

  note(i) {
    const s = this.state;
    if (s.lines[i]) return this.text(s.lines[i].segs, 'plain');
    if (s.memos[i]) return '메모: ' + this.text(s.memos[i].segs, 'plain');
    if (s.nodes[i]) return s.nodes[i].name;
    if (s.rels[i]) return `${s.nodes[s.rels[i].a]?.name} - ${s.nodes[s.rels[i].b]?.name}: ${s.rels[i].name}`;
    if (s.rows[i]) return this.rowLabel(i);
    return i;
  }

  op(who, st, tmp, created) {
    const s = this.state;
    const name = st.op;
    const inp = st.input || {};
    const r = (k) => this.res(this.need(inp, k), tmp);
    let made = null;
    switch (name) {
      case 'node.add':
        made = this.newId('n');
        s.nodes[made] = { name: this.need(inp, 'name'), kind: inp.kind || '', note: inp.note || '' };
        break;
      case 'node.update': {
        const i = r('node');
        this.has(s.nodes, i);
        for (const k of ['name', 'kind', 'note']) if (inp[k] !== undefined) s.nodes[i][k] = inp[k];
        this.touch(who, i);
        break;
      }
      case 'node.remove': {
        const i = r('node');
        this.has(s.nodes, i);
        this.gone(who, `인물과 장소: ${s.nodes[i].name}`);
        this.plainify(i);
        delete s.nodes[i];
        for (const k of Object.keys(s.rels)) if (s.rels[k].a === i || s.rels[k].b === i) delete s.rels[k];
        for (const m of Object.values(s.memos)) if (m.target === i) m.target = null;
        this.touch(who, i);
        break;
      }
      case 'relation.add': {
        const a = r('a');
        const b = r('b');
        this.has(s.nodes, a);
        this.has(s.nodes, b);
        made = this.newId('r');
        s.rels[made] = { a, b, name: inp.name || '연관 있다' };
        break;
      }
      case 'relation.update': {
        const i = r('relation');
        this.has(s.rels, i);
        s.rels[i].name = this.need(inp, 'name');
        this.touch(who, i);
        break;
      }
      case 'relation.remove': {
        const i = r('relation');
        this.has(s.rels, i);
        this.gone(who, `관계: ${this.note(i)}`);
        delete s.rels[i];
        this.touch(who, i);
        break;
      }
      case 'row.add': {
        const list = this.need(inp, 'list');
        if (list !== 'fact' && list !== 'scene') throw new OpError('INVALID_INPUT', 'list 는 fact 나 scene 이다');
        made = this.newId(list === 'fact' ? 'f' : 's');
        s.rows[made] = { title: inp.title || '', lines: [] };
        this.place(list === 'fact' ? s.facts : s.scenes, this.res(inp.after ?? null, tmp), made);
        const tmp2 = { ...tmp };
        if (st.as) tmp2[st.as] = made;
        for (const t of inp.lines || []) {
          const li = this.newId('l');
          s.lines[li] = { parent: made, segs: this.parse(t, tmp2, who) };
          s.rows[made].lines.push(li);
          this.touch(who, li);
          created.push(li);
        }
        break;
      }
      case 'row.move': {
        const i = r('row');
        const list = s.facts.includes(i) ? s.facts : s.scenes;
        if (!list.includes(i)) throw new OpError('TARGET_NOT_FOUND', `${i} 를 찾을 수 없다`);
        list.splice(list.indexOf(i), 1);
        this.place(list, this.res(inp.after ?? null, tmp), i);
        this.touch(who, i);
        break;
      }
      case 'row.update': {
        const i = r('row');
        this.has(s.rows, i);
        s.rows[i].title = inp.title || '';
        this.touch(who, i);
        break;
      }
      case 'row.remove': {
        const i = r('row');
        this.has(s.rows, i);
        const words = s.rows[i].lines.map((l) => this.text(s.lines[l].segs, 'plain')).join(' / ');
        this.gone(who, `${this.rowLabel(i)}: ${words}`);
        this.plainify(i);
        for (const l of s.rows[i].lines) delete s.lines[l];
        const list = s.facts.includes(i) ? s.facts : s.scenes;
        list.splice(list.indexOf(i), 1);
        delete s.rows[i];
        for (const m of Object.values(s.memos)) if (m.target === i) m.target = null;
        this.touch(who, i);
        break;
      }
      case 'line.add': {
        const p = r('parent');
        this.has(s.rows, p);
        made = this.newId('l');
        s.lines[made] = { parent: p, segs: this.parse(this.need(inp, 'text'), tmp, who) };
        if (inp.after !== undefined) this.place(s.rows[p].lines, this.res(inp.after, tmp), made);
        else s.rows[p].lines.push(made);
        this.touch(who, p);
        break;
      }
      case 'line.update': {
        const i = r('line');
        this.has(s.lines, i);
        s.lines[i].segs = this.parse(this.need(inp, 'text'), tmp, who);
        this.touch(who, i);
        break;
      }
      case 'line.remove': {
        const i = r('line');
        this.has(s.lines, i);
        this.gone(who, this.note(i));
        s.rows[s.lines[i].parent].lines = s.rows[s.lines[i].parent].lines.filter((x) => x !== i);
        delete s.lines[i];
        this.touch(who, i);
        break;
      }
      case 'memo.add':
        made = this.newId('m');
        s.memos[made] = { segs: this.parse(this.need(inp, 'text'), tmp, who), target: this.res(inp.target ?? null, tmp) };
        break;
      case 'memo.update': {
        const i = r('memo');
        this.has(s.memos, i);
        s.memos[i].segs = this.parse(this.need(inp, 'text'), tmp, who);
        this.touch(who, i);
        break;
      }
      case 'memo.attach': {
        const i = r('memo');
        this.has(s.memos, i);
        s.memos[i].target = this.res(inp.target ?? null, tmp);
        this.touch(who, i);
        break;
      }
      case 'memo.remove': {
        const i = r('memo');
        this.has(s.memos, i);
        this.gone(who, this.note(i));
        delete s.memos[i];
        this.touch(who, i);
        break;
      }
      default:
        throw new OpError('INVALID_INPUT', `모르는 조작 ${name}`);
    }
    if (made) {
      created.push(made);
      this.touch(who, made);
      if (st.as) tmp[st.as] = made;
    }
    return name;
  }

  gone(who, text) {
    this.goneNow.push(text);
  }

  apply(who, steps, cause = {}) {
    if (!Array.isArray(steps) || !steps.length) throw new OpError('INVALID_INPUT', '조작이 없다');
    const bak = this.clone();
    const tmp = {};
    const created = [];
    this.touched = new Set();
    this.goneNow = [];
    const beforeText = {};
    for (const st of steps) {
      const id = st.input?.line || st.input?.memo;
      if (id && !beforeText[id]) beforeText[id] = this.note(id);
    }
    try {
      for (const st of steps) this.op(who, st, tmp, created);
      if (who === 'ai') {
        // 사람이 고친 것을 AI 가 모른 채 덮어쓰지 않게 한다.
        const clash = [...this.touched].filter((i) => this.humanIds.has(i));
        if (clash.length) throw new OpError('STALE', `사람이 방금 고친 것(${clash.join(', ')})을 네가 아직 받지 못했다. 아래 변경을 읽고 다시 보내라.`);
      }
    } catch (e) {
      this.state = bak;
      this.logReject(who, steps, e);
      throw e;
    }
    const s = this.state;
    s.rev += 1;
    this.snaps[s.rev] = this.clone();
    const changed = [...this.touched];
    const summary = changed.map((i) => (beforeText[i] && beforeText[i] !== this.note(i) ? `${i}: "${beforeText[i]}" 에서 "${this.note(i)}" 로` : `${i}: ${this.note(i)}`));
    if (who === 'ai') {
      this.latestAi = new Set(changed);
      for (const i of changed) this.sinceHuman.add(i);
      this.removed.push(...this.goneNow);
    } else {
      this.latestAi = new Set();
      this.sinceHuman = new Set();
      this.removed = [];
      const words = [...summary, ...this.goneNow.map((g) => `지움: ${g}`)];
      this.humanPending.push(...words);
      for (const i of changed) this.humanIds.add(i);
    }
    const feedText = summary.concat(this.goneNow.map((g) => `지움: ${g}`));
    this.feed.push({ rev: s.rev, who, at: Date.now(), words: cause.human_words || null, items: feedText });
    if (this.feed.length > 200) this.feed.shift();
    this.persist({ who, rev: s.rev, steps, cause, summary: feedText, state: s });
    this.notify();
    return { revision: `h${s.rev}`, ids: tmp, created, summary: feedText };
  }

  logReject(who, steps, e) {
    if (this.dir) fs.appendFileSync(path.join(this.dir, 'history.jsonl'), JSON.stringify({ at: new Date().toISOString(), who, rejected: e.code, message: e.message, steps }) + '\n');
  }

  restore(who, to) {
    const m = /^h(\d+)$/.exec(String(to));
    if (!m || !this.snaps[m[1]]) throw new OpError('TARGET_NOT_FOUND', '그 revision 이 없다');
    const rev = this.state.rev + 1;
    this.state = JSON.parse(JSON.stringify(this.snaps[m[1]]));
    this.state.rev = rev;
    this.snaps[rev] = this.clone();
    this.latestAi = new Set();
    this.feed.push({ rev, who, at: Date.now(), words: null, items: [`${to} 의 내용으로 되돌림`] });
    this.persist({ who, rev, restore: to, state: this.state });
    this.notify();
    return { revision: `h${rev}`, summary: [`${to} 의 내용으로 되돌렸다`] };
  }

  // AI 쪽 응답에 사람의 변경을 함께 담는다. 전한 뒤에는 비운다.
  takeHuman() {
    const out = this.humanPending;
    this.humanPending = [];
    this.humanIds = new Set();
    return out;
  }

  // AI 가 읽는 글
  renderForAi({ scope = null, memos = true, memoLabel = '메모' } = {}) {
    const s = this.state;
    const L = [`작업의 지금 revision: h${s.rev}`, '', '인물과 장소'];
    if (!Object.keys(s.nodes).length) L.push('- 없음');
    for (const [i, n] of Object.entries(s.nodes)) L.push(`- [${n.name}](${i}) ${n.kind}${n.note ? `: ${n.note}` : ''}`);
    for (const [i, r] of Object.entries(s.rels)) L.push(`- (${i}) [${s.nodes[r.a]?.name}](${r.a}), [${s.nodes[r.b]?.name}](${r.b}): ${r.name}`);
    L.push('', '사실');
    if (!s.facts.length) L.push('- 없음');
    for (const f of s.facts) s.rows[f].lines.forEach((l, k) => L.push(`${k === 0 ? `- (${f})` : '       '} ${l}: ${this.text(s.lines[l].segs)}`));
    L.push('', '장면');
    if (!s.scenes.length) L.push('- 없음');
    s.scenes.forEach((r, k) => {
      if (scope && !scope.includes(r)) return;
      const head = `${k + 1}. (${r})${s.rows[r].title ? ` 제목: ${s.rows[r].title}` : ''}`;
      if (!s.rows[r].lines.length) L.push(`${head} (글 없음)`);
      s.rows[r].lines.forEach((l, j) => L.push(`${j === 0 ? head : '       '} ${l}: ${this.text(s.lines[l].segs)}`));
    });
    if (memos) {
      L.push('', memoLabel);
      if (!Object.keys(s.memos).length) L.push('- 없음');
      for (const [i, m] of Object.entries(s.memos)) L.push(`- (${i})${m.target ? ` ${m.target} 에 붙음:` : ''} ${this.text(m.segs)}`);
    }
    if (this.selection) {
      L.push('', `사람이 결과물에서 고른 것(${this.selection.id}): "${this.selection.quote}"${this.selection.scene ? ` (장면 ${this.selection.scene})` : ''}${this.selection.words ? ` 사람의 말: ${this.selection.words}` : ''}`);
    }
    return L.join('\n');
  }

  // 화면이 그리는 자료
  view() {
    const s = this.state;
    const mark = (i) => (this.latestAi.has(i) ? 'latest' : this.sinceHuman.has(i) ? 'recent' : '');
    const seg = (segs) => segs.map((g) => {
      if (typeof g === 'string') return { text: g };
      if (g.n) return { text: g.t ?? s.nodes[g.n]?.name ?? '?', node: g.n };
      return { text: this.rowLabel(g.r), row: g.r };
    });
    const row = (r, k) => ({
      id: r, n: k + 1, title: s.rows[r].title, mark: mark(r),
      lines: s.rows[r].lines.map((l) => ({ id: l, segs: seg(s.lines[l].segs), edit: this.editText(s.lines[l].segs), mark: mark(l) })),
    });
    return {
      rev: s.rev,
      facts: s.facts.map(row),
      scenes: s.scenes.map(row),
      nodes: Object.entries(s.nodes).map(([id, n]) => ({ id, ...n, mark: mark(id) })),
      rels: Object.entries(s.rels).map(([id, r]) => ({ id, a: s.nodes[r.a]?.name, b: s.nodes[r.b]?.name, aid: r.a, bid: r.b, name: r.name, mark: mark(id) })),
      memos: Object.entries(s.memos).map(([id, m]) => ({ id, target: m.target, targetLabel: m.target ? this.note(m.target) : null, segs: seg(m.segs), edit: this.editText(m.segs), mark: mark(id) })),
      removed: this.removed,
      artifacts: this.artifacts,
      selection: this.selection,
      feed: this.feed.slice(-30).reverse(),
    };
  }
}
