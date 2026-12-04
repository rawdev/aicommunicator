// 위쪽 줄의 눈에 띄는 안내(rawdev 2026-12-04). AI 에게 선택을 보낸 뒤의 안내가 흐린 13px 글이라 지나치기 쉬웠고, aic watch 꺼짐 표시도 작은
// 아이콘 색뿐이라 알아보기 어려웠다. 실제 host.js 의 setStatus 와 METHODS.shareSelection 을 vm 으로 돌려 notice 가 붙고 다음 글에서 떨어지는지,
// 선택을 보낸 뒤의 안내가 notice 로 나오는지 본다. 색과 크기는 index.html 의 규칙을 보고, 실제 브라우저에서 보이는 모양은
// tests/browser/watch-state.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { koreanHost } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

type Node = string | { tagName: string; className: string; textContent: string };

/** 상태 줄(#status)의 가짜. 글, 자식, class 만 흉내 낸다. */
function fakeStatus() {
  const classes = new Set<string>();
  const el = {
    children: [] as Node[],
    title: '',
    get textContent(): string {
      return el.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    },
    set textContent(v: string) {
      el.children = v === '' ? [] : [v];
    },
    replaceChildren: (...nodes: Node[]) => {
      el.children = nodes;
    },
    append: (...nodes: Node[]) => {
      el.children.push(...nodes);
    },
    classList: {
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name: string) => classes.has(name),
    },
  };
  return { el, classes };
}

function statusLine() {
  const status = fakeStatus();
  const env = vm.createContext({
    statusEl: status.el,
    document: { createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: '', textContent: '' }) },
    button: (label: string, _run: () => void, className: string) => ({ tagName: 'BUTTON', className, textContent: label }),
  });
  vm.runInContext(slice('function setStatus(', '\nfunction showMessage('), env);
  const setStatus = vm.runInContext('setStatus', env) as (text: string, bad?: boolean, wrap?: boolean, action?: unknown, notice?: boolean) => void;
  const on = () => [...status.classes].sort();
  return { setStatus, el: status.el, on };
}

test('setStatus 의 notice: 글을 감싼 칸에 안내 모양을 두고 줄이지 않으며, notice 를 주지 않은 다음 글에서 떨어진다', () => {
  const s = statusLine();
  s.setStatus('선택 sel-1 을 AI 에게 보냈습니다', false, false, null, true);
  assert.deepEqual(s.on(), ['has-notice', 'wrap'], 'notice 는 줄이지 않는다. 외부 연결 알림의 .notice 와 겹치지 않는 이름이다');
  assert.equal(s.el.textContent, '선택 sel-1 을 AI 에게 보냈습니다');
  assert.equal(s.el.title, '선택 sel-1 을 AI 에게 보냈습니다');
  assert.deepEqual(s.el.children, [{ tagName: 'SPAN', className: 'status-notice', textContent: '선택 sel-1 을 AI 에게 보냈습니다' }], '바탕은 글을 감싼 칸에만 깐다');

  s.setStatus('저장했습니다');
  assert.deepEqual(s.on(), [], '다음 글은 원래 모양이다');
  assert.deepEqual(s.el.children, ['저장했습니다']);

  s.setStatus('안내', false, false, null, true);
  s.setStatus('잘못됐습니다', true);
  assert.deepEqual(s.on(), ['bad'], '잘못을 알리는 글도 notice 를 지운다');
  s.setStatus('다 보이는 글', false, true);
  assert.deepEqual(s.on(), ['wrap']);

  // 버튼을 함께 주면 안내 칸 뒤에 둔다
  s.setStatus('폴더에 저장했습니다', false, false, { label: '폴더 열기', run: () => undefined }, true);
  assert.deepEqual(s.el.children, [{ tagName: 'SPAN', className: 'status-notice', textContent: '폴더에 저장했습니다' }, ' ', { tagName: 'BUTTON', className: 'btn status-action', textContent: '폴더 열기' }]);
});

test('화면에서 선택을 AI 에게 보내면(shareSelection) 그 안내는 notice 로 보인다', async () => {
  const calls: unknown[][] = [];
  const env = vm.createContext({
    ...koreanHost(),
    renderedRevs: new Set(['r1']),
    shownInstance: 'p1',
    documentId: 'doc-1',
    screenPickAt: { doc: 'doc-1', instance: 'p1' },
    api: async () => ({ ok: true, selection: 'sel-7' }),
    setStatus: (...args: unknown[]) => calls.push(args),
  });
  vm.runInContext(slice('const METHODS = {', '\nfunction validMessage(d)'), env);
  const share = vm.runInContext('(p) => METHODS.shareSelection(p)', env) as (p: unknown) => Promise<unknown>;
  await share({ base: 'r1', role: 'reference', said: '여기', payload: {}, records: [] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['선택 sel-7 을 AI 에게 보냈습니다. AI 가 반응하지 않으면 aic watch 가 켜져 있는지 AI 에게 물어보세요', false, true, null, true]);
});

/** index.html 의 style 에서 그 선택자의 규칙 본문. */
function rule(selector: string): string {
  const at = HTML.indexOf(`\n  ${selector} {`);
  assert.ok(at >= 0, `index.html 에서 ${selector} 규칙을 찾지 못했다`);
  return HTML.slice(HTML.indexOf('{', at) + 1, HTML.indexOf('}', at));
}

test('index.html: 안내는 본문 색의 굵은 글을 옅은 강조색 바탕에, aic watch 꺼짐은 경고색 테두리와 옅은 경고색 바탕, 굵은 선, 조금 큰 아이콘으로 보인다', () => {
  const notice = rule('#status.has-notice');
  assert.match(notice, /color: var\(--text\)/);
  assert.match(notice, /font-weight: 600/);
  const box = rule('#status .status-notice');
  assert.match(box, /background: color-mix\(in srgb, var\(--accent\) \d+%, transparent\)/, '밝은 화면과 어두운 화면에서 모두 맞게 투명과 섞는다');
  assert.match(box, /padding: /);
  assert.match(box, /border-radius: /);
  assert.match(box, /display: inline-block; max-width: 100%/, '바탕 칸은 상태 줄보다 넓어지지 않고, 길면 칸 안에서 줄을 바꾼다');

  const off = rule('#watchState[data-watch="off"]');
  assert.match(off, /color: var\(--warn\)/);
  assert.match(off, /border-color: var\(--warn\)/);
  assert.match(off, /background: color-mix\(in srgb, var\(--warn\) \d+%, transparent\)/);
  const icon = rule('#watchState[data-watch="off"] svg');
  assert.match(icon, /stroke-width: 2/);
  const size = /width: (\d+)px; height: (\d+)px/.exec(icon);
  assert.ok(size && Number(size[1]) > 16 && Number(size[1]) <= 20 && size[1] === size[2], '16px 보다 조금 크고 28px 버튼 안에 든다');
  assert.equal(rule('#watchState[data-watch="on"]').trim(), 'color: var(--accent);', '켜짐은 그대로다');
  for (const body of [notice, box, off, icon]) assert.doesNotMatch(body, /animation/, '계속 움직이는 효과는 두지 않는다');
});
