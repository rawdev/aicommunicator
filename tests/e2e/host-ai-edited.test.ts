// 화면 목록의 "AI 가 고침" 표시(rawdev 2026-12-11). AI 가 편집 인스턴스가 아닌 화면을 instance 로 고치면 사람의 화면은 옮겨 가지 않고, 인스턴스
// 읽기의 aiEdited 로 목록의 그 줄에 작은 표시만 단다. 실제 host.js 의 그 칸을 vm 으로 돌려, 표시를 달 화면과 사람이 주 화면이나 보기 탭으로 보면
// 내려가는 것을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const EN = fs.readFileSync(new URL('../../packages/host-ui/src/lang-en.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

function marks() {
  const store = new Map<string, string>();
  const env = vm.createContext({
    storageGet: (k: string) => store.get(k) ?? null,
    storageSet: (k: string, v: string) => store.set(k, v),
    documentId: 'doc-1',
    shownInstance: 'p1',
    viewInstance: null,
  });
  vm.runInContext(slice('// AI 가 편집 인스턴스가 아닌 화면을 고친 표시', 'function renderInstances() {'), env);
  const set = (name: string, value: unknown) => {
    (env as Record<string, unknown>)[name] = value;
  };
  const of = (s: object) => [...(vm.runInContext('aiEditedMarks', env)(s) as Set<string>)].sort();
  return { store, set, of };
}

const state = (aiEdited: Record<string, string>, editing = 'p1') => ({
  editing: { id: editing },
  instances: [
    { id: 'p1', active: true },
    { id: 'p2', active: true },
    { id: 'p3', active: true },
    { id: 'p4', active: false },
  ],
  aiEdited,
});

test('표시: AI 가 고친 화면 가운데 지금 고치는 화면, 지운 화면, 사람이 이미 본 revision 은 빼고 단다', () => {
  const m = marks();
  assert.deepEqual(m.of(state({})), []);
  assert.deepEqual(m.of({ editing: { id: 'p1' }, instances: [] }), [], '옛 코어(aiEdited 없음)는 표시가 없다');
  assert.deepEqual(m.of(state({ p1: 'r5', p2: 'r6', p3: 'r7', p4: 'r8' })), ['p2', 'p3']);
});

test('보기 탭으로 열거나 주 화면으로 보면 그 revision 을 본 것으로 적어 내린다. AI 가 다시 고치면 다시 단다', () => {
  const m = marks();
  assert.deepEqual(m.of(state({ p2: 'r6', p3: 'r7' })), ['p2', 'p3']);
  m.set('viewInstance', { id: 'p2', doc: 'doc-1' });
  assert.deepEqual(m.of(state({ p2: 'r6', p3: 'r7' })), ['p3'], '보기 탭으로 본 p2 는 내려간다');
  m.set('viewInstance', null);
  assert.deepEqual(m.of(state({ p2: 'r6', p3: 'r7' })), ['p3'], '보기를 닫아도 본 것은 본 것이다');
  assert.deepEqual(m.of(state({ p2: 'r9', p3: 'r7' })), ['p2', 'p3'], 'AI 가 다시 고치면 다시 단다');
  // 사람이 p3 으로 옮겨 주 화면으로 보았다가 돌아와도 p3 은 본 것이다
  m.set('shownInstance', 'p3');
  assert.deepEqual(m.of(state({ p2: 'r9', p3: 'r7' }, 'p3')), ['p2']);
  m.set('shownInstance', 'p1');
  assert.deepEqual(m.of(state({ p2: 'r9', p3: 'r7' })), ['p2']);
  // 다른 작업의 보기는 이 작업의 것으로 적지 않는다
  m.set('viewInstance', { id: 'p2', doc: 'doc-2' });
  assert.deepEqual(m.of(state({ p2: 'r9', p3: 'r7' })), ['p2']);
  assert.deepEqual(JSON.parse(m.store.get('aic-ai-edit-seen:doc-1')!), { p2: 'r6', p3: 'r7' });
});

test('host.js: 목록의 줄과 목록 버튼에 표시를 달고, 보기를 열거나 주 화면을 올리면 다시 그린다. 글은 두 언어가 있다', () => {
  assert.match(HOST, /const edited = aiEditedMarks\(s\);\n\s*instanceToggle\.classList\.toggle\('ai-edited', edited\.size > 0\);/);
  assert.match(HOST, /screenRow\(s, i, plugins\[n\], removable, groups, edited\.has\(i\.id\)\)/);
  assert.match(HOST, /aiEdited \? h\('span', \{ class: 'ai-edited-mark', 'data-ai-edited': i\.id/);
  assert.match(HOST, /showTab\('view'\);\n\s*\/\/ [^\n]*\n\s*renderInstances\(\);\n\}/);
  assert.match(HTML, /\.menu-row \.ai-edited-mark \{/);
  assert.match(HTML, /#instanceToggle\.ai-edited::after \{/);
  assert.match(EN, /'AI 가 고침': 'Changed by AI'/);
});
