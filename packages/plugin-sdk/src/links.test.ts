// 링크 칸의 공통 모듈(links.js)의 시험. 답 읽기, 대상 수 줄, 접힌 칸과 편 칸을 보고, 화면 파일에 넣은 글이 이 파일의 것과 같은지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { LINKS_CSS, LINKS_WORDS, linksBlock, linksByRecord, linksCountLine, linksFill, linksStyle, linksTargetCount, linksWords } from './links.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = (text: string) => {
  const t = text.replace(/\r\n/g, '\n');
  const a = t.indexOf('// links:begin');
  const b = t.indexOf('// links:end');
  assert.ok(a >= 0 && b > a, '표시가 있다');
  return t.slice(a, b);
};

/** 아주 작은 DOM. 요소는 tag, className, 속성, 자식(요소나 글), 처리기만 지닌다. */
class El {
  className = '';
  children: Array<El | string> = [];
  attrs = new Map<string, string>();
  handlers = new Map<string, (e: unknown) => void>();
  textContent = '';
  constructor(public tag: string) {}
  append(...c: Array<El | string>) { this.children.push(...c); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  addEventListener(k: string, fn: (e: unknown) => void) { this.handlers.set(k, fn); }
}
const doc = { createElement: (tag: string) => new El(tag) };
const text = (n: El | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const find = (n: El | string, cls: string, out: El[] = []): El[] => {
  if (typeof n === 'string') return out;
  if (n.className === cls) out.push(n);
  for (const c of n.children) find(c, cls, out);
  return out;
};

const summary = {
  base: 'h9', instance: 'p2', record: null, total: 3,
  links: [
    { id: 'lnk1', label: '설치 장면', from: 'n2', screens: [{ instance: 'p1', title: 'Story', plugin: 'aic.story', targets: ['s1', 's2'] }, { instance: 'p3', title: 'Plan', plugin: 'aic.plan', targets: ['t4'] }], deleted: [] },
    { id: 'lnk2', from: 'n2', screens: [{ instance: 'p1', title: 'Story', plugin: 'aic.story', targets: ['s3'] }], deleted: [{ id: 's9', type: 'row' }] },
    { id: 'lnk3', from: 'n5', screens: [], deleted: [] },
    { id: 'bad' },
    null,
  ],
};

test('linksByRecord: 출발 record 마다 링크를 모으고 모양이 틀린 것은 뺀다', () => {
  const m = linksByRecord(summary as never);
  assert.deepEqual([...m.keys()], ['n2', 'n5']);
  assert.deepEqual(m.get('n2')!.map((l) => l.id), ['lnk1', 'lnk2']);
  assert.equal(linksByRecord(null).size, 0);
  assert.equal(linksByRecord({ links: 'x' } as never).size, 0);
});

test('linksCountLine 과 linksTargetCount: 화면마다 대상 수이고 화면이 준 말을 쓴다', () => {
  const [l1, l2] = summary.links as never[];
  assert.equal(linksCountLine(l1), 'Story: 2 records, Plan: 1 record');
  assert.equal(linksCountLine(l2), 'Story: 1 record');
  assert.equal(linksTargetCount(l1), 3);
  assert.equal(linksCountLine(l1, { record: 'record {n}개', records: 'record {n}개' }), 'Story: record 2개, Plan: record 1개');
  // 빈 글이나 글자가 아닌 것은 영어로 둔다
  assert.equal(linksWords({ record: '', records: 3 as never }).records, LINKS_WORDS.records);
  assert.equal(linksFill('{a} {b}', { a: 1 }), '1 {b}');
});

test('linksBlock: 접힌 칸은 이름과 대상 수만, 편 칸은 화면마다 머리와 글, 기다리는 중, 너무 긴 것, 읽지 못한 것, 지워진 것을 보인다', () => {
  const l1 = summary.links[0] as never;
  let toggled = 0;
  const closed = linksBlock(doc, l1, { open: false, onToggle: () => { toggled += 1; } }) as El;
  assert.equal(closed.attrs.get('data-link'), 'lnk1');
  assert.match(text(closed), /설치 장면/);
  assert.match(text(closed), /Story: 2 records, Plan: 1 record/);
  assert.equal(find(closed, 'aic-links-body').length, 0, '접힌 칸에는 글이 없다');
  const head = find(closed, 'aic-links-head')[0];
  assert.equal(head.attrs.get('aria-expanded'), 'false');
  head.handlers.get('click')!({ stopPropagation() {} });
  assert.equal(toggled, 1);

  // 편 칸, 글이 아직 없다
  const waiting = linksBlock(doc, l1, { open: true }) as El;
  assert.equal(find(waiting, 'aic-links-head')[0].attrs.get('aria-expanded'), 'true');
  assert.equal(find(waiting, 'aic-links-note').map(text).join('|'), 'Reading...|Reading...');

  // 편 칸, 글이 왔다. 글은 글 노드로 들어가 HTML 로 읽히지 않는다
  const detail = {
    ...(l1 as object),
    screens: [
      { instance: 'p1', title: 'Story', plugin: 'aic.story', targets: ['s1', 's2'], scopeLabel: 'scenes s1, s2', text: 'S1 <b>영희가 도착한다</b>', chars: 20 },
      { instance: 'p3', title: 'Plan', plugin: 'aic.plan', targets: ['t4'], error: 'no project' },
    ],
  };
  const open = linksBlock(doc, l1, { open: true, detail: detail as never }) as El;
  assert.deepEqual(find(open, 'aic-links-screen').map(text), ['Story (aic.story): 2 records', 'Plan (aic.plan): 1 record']);
  const pre = find(open, 'aic-links-text');
  assert.equal(pre.length, 1);
  assert.equal(pre[0].tag, 'pre');
  assert.deepEqual(pre[0].children, ['S1 <b>영희가 도착한다</b>']);
  assert.match(text(open), /This screen could not read them: no project/);
  // 다른 링크의 detail 은 쓰지 않는다
  assert.match(text(linksBlock(doc, l1, { open: true, detail: { ...detail, id: 'lnk9' } as never }) as El), /Reading\.\.\./);

  // 너무 긴 링크와 지워진 대상, 화면이 준 말
  const large = { id: 'lnk2', from: 'n2', large: true, screens: [{ instance: 'p1', title: 'Story', plugin: 'aic.story', targets: ['s3'], chars: 250000 }], deleted: [{ id: 's9', type: 'row' }] };
  const big = linksBlock(doc, large as never, { open: true, detail: large as never, words: { link: '링크 {id}', large: '깁니다({chars}자)', deleted: '지워짐: {list}' } }) as El;
  assert.match(text(big), /링크 lnk2/, '이름이 없으면 링크 id');
  assert.deepEqual(find(big, 'aic-links-note').map(text), ['깁니다(250,000자)', '지워짐: s9']);
  assert.equal(find(big, 'aic-links-text').length, 0);
});

test('linksStyle: head 가 있는 문서에 모양을 한 번만 넣는다', () => {
  const head = new El('head');
  let found: El | null = null;
  const d = { createElement: (tag: string) => new El(tag), head, querySelector: () => found };
  linksStyle(d);
  assert.equal(head.children.length, 1);
  found = head.children[0] as El;
  assert.equal(found.textContent, LINKS_CSS);
  linksStyle(d);
  assert.equal(head.children.length, 1);
  linksStyle(doc); // head 가 없으면 하지 않는다
});

test('표시 사이는 import, export, document 없이 혼자 돌고, 화면 파일에 넣은 글이 이 파일의 것과 같다', () => {
  const body = cut(fs.readFileSync(path.join(here, 'links.js'), 'utf8'));
  assert.doesNotMatch(body, /\bimport\b|\bexport\b|document\.|window\.|parent\.|innerHTML/, '표시 사이는 혼자 돌고 HTML 로 넣지 않는다');
  const ctx = vm.createContext({});
  vm.runInContext(`${body}\nglobalThis.out = linksCountLine({ screens: [{ title: 'A', targets: ['x'] }] });`, ctx);
  assert.equal(ctx.out, 'A: 1 record');
  for (const plugin of ['plugin-tree', 'plugin-mindmap', 'plugin-plan', 'plugin-flowchart']) {
    const ui = fs.readFileSync(path.join(here, '../..', plugin, 'ui/index.html'), 'utf8');
    assert.equal(cut(ui), body, `${plugin} 의 ui/index.html 이 다르다. node packages/${plugin}/build.mjs 로 다시 넣는다`);
  }
});
