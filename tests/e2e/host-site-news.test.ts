// 새 버전 알림 줄의 등록 사이트 소식(rawdev 2026-12-15, aic-registry 의 return-visits-plan 2절). GET /api/updates 의 site 를 받아 이 브라우저에서
// 아직 보지 않은 플러그인이 있을 때만 "등록 사이트의 새 플러그인: 이름들" 을 보이고, 펼치면 이름마다 사이트의 그 플러그인 쪽 링크(새 창)와 사이트 처음
// 화면 링크가 나오는지, 처음 읽은 소식은 본 것으로 두는지, [닫기] 가 id 들을 localStorage 에 남기는지, 이름이 글로만 들어가는지를 host.js 의
// 조각을 가짜 화면 함수로 돌려 본다. 플러그인 창 아래의 작은 링크 둘(플러그인 더 찾기, 커뮤니티)도 본다.
// 같은 줄의 사이트 글(새소식과 공지, rawdev 2026-12-16)도 본다. 처음 읽을 때 새소식은 본 것으로 두고 고정된 공지는 보이는지, 하나면 제목을 여럿이면
// 수를 보이는지, 펼치면 글마다 새 창 링크와 "모든 소식" 링크가 있는지, [닫기] 가 글 번호를 따로 남기는지, 제목이 글로만 들어가는지를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hostLang } from './host-lang.ts';

const DIR = new URL('../../packages/host-ui/src/', import.meta.url);
const HOST = fs.readFileSync(new URL('host.js', DIR), 'utf8');

type FakeNode = { tag: string; props: Record<string, any>; children: Array<FakeNode | string> };
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
});
const fakeButton = (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);
const text = (n: FakeNode | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const all = (n: FakeNode | string, pick: (n: FakeNode) => boolean): FakeNode[] => (typeof n === 'string' ? [] : [...(pick(n) ? [n] : []), ...n.children.flatMap((c) => all(c, pick))]);

function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

const UPDATE_LINE = slice('// ---- 새 버전 알림(035 14절', '// ---- 사용 통계 보내기');
const SEEN = 'aic-site-news-seen';
const SITE = 'https://aic.example.test';

/** 이 브라우저의 localStorage. broken 이면 읽기와 쓰기가 모두 던진다. */
function fakeStorage(broken = false) {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem(k: string) {
      if (broken) throw new Error('denied');
      return m.has(k) ? m.get(k)! : null;
    },
    setItem(k: string, v: string) {
      if (broken) throw new Error('denied');
      m.set(k, String(v));
    },
  };
}

/** 알림 줄을 가짜 화면 함수로 띄운다. answer 를 바꾸고 refresh() 를 부르면 코어의 다음 답을 읽는다. */
function load(language: 'ko' | 'en' = 'ko', storage = fakeStorage()) {
  const line = {
    hidden: true,
    children: [] as FakeNode[],
    replaceChildren(...n: FakeNode[]) {
      this.children = n;
    },
    querySelector: () => null,
  };
  const state = { answer: null as unknown };
  const l = hostLang(language);
  const env = vm.createContext({
    ...l,
    lang: language,
    h: fakeH,
    button: fakeButton,
    copyRow: () => null,
    localScreen: () => true,
    api: async () => state.answer,
    localStorage: storage,
    document: { getElementById: (id: string) => (id === 'updateLine' ? line : null) },
  });
  vm.runInContext(`${UPDATE_LINE}\nthis.refresh = refreshUpdates;`, env);
  const refresh = (env as unknown as { refresh: () => Promise<void> }).refresh;
  const root = () => fakeH('div', null, ...line.children);
  const click = (mark: string) => {
    const b = all(root(), (x) => x.props['data-update'] === mark)[0];
    assert.ok(b, `[data-update=${mark}] 가 있다`);
    b.props.on.click();
  };
  return { line, state, refresh, root, click, storage };
}

const item = (id: string, title: string) => ({ id, title, url: `${SITE}/plugins/${id}` });
const answer = (items: unknown[], over: Record<string, unknown> = {}) => ({ ok: true, off: false, checkedAt: '2026-12-15T00:00:00.000Z', package: null, plugins: [], site: { checkedAt: '2026-12-15T00:00:00.000Z', home: `${SITE}/`, items }, ...over });

test('화면: 이 브라우저가 소식을 처음 읽으면 모두 본 것으로 두고 보이지 않는다. 그 뒤 새로 생긴 것만 알리고 [닫기] 가 id 를 남긴다', async () => {
  const s = load();
  s.state.answer = answer([item('rawdev.novel', 'Novel'), item('aic.plan', 'Plan'), item('maker.chart', 'Chart')]);
  await s.refresh();
  assert.equal(s.line.hidden, true, '처음 읽은 것은 새것으로 보이지 않는다');
  assert.deepEqual(JSON.parse(s.storage.map.get(SEEN)!), ['rawdev.novel', 'aic.plan', 'maker.chart']);
  // 다시 읽어도 같은 것이면 보이지 않는다
  await s.refresh();
  assert.equal(s.line.hidden, true);

  // 사이트에 새 플러그인 둘이 생겼다. 제목은 다른 사람이 쓴 글이다
  const evil = '<img src=x onerror="alert(1)">Evil';
  s.state.answer = answer([item('maker.evil', evil), item('rawdev.novel', 'Novel'), item('maker.map', 'Map'), item('aic.plan', 'Plan')]);
  await s.refresh();
  assert.equal(s.line.hidden, false);
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), `등록 사이트의 새 플러그인: ${evil}, Map`, '수가 아니라 이름을 적는다');
  // 줄에서도 이름은 글 노드 하나로만 들어간다
  assert.deepEqual(toggle.children, [`등록 사이트의 새 플러그인: ${evil}, Map`]);
  assert.equal(toggle.props.title, '새 플러그인 보기');
  assert.equal(all(s.root(), (x) => x.props['data-update'] === 'body').length, 0, '처음에는 접혀 있다');

  s.click('toggle');
  const links = all(s.root(), (x) => x.tag === 'a' && 'data-site-news-link' in x.props);
  assert.deepEqual(
    links.map((a) => [a.props['data-site-news-link'], a.props.href, a.props.target, a.props.rel]),
    [
      ['maker.evil', `${SITE}/plugins/maker.evil`, '_blank', 'noopener noreferrer'],
      ['maker.map', `${SITE}/plugins/maker.map`, '_blank', 'noopener noreferrer'],
    ],
  );
  // 이름은 글 노드 하나로만 들어간다(태그로 풀리지 않는다)
  assert.deepEqual(links[0].children, [evil]);
  assert.equal(text(all(s.root(), (x) => x.props['data-site-news'] === 'maker.evil')[0]), `${evil} (maker.evil)`);
  const home = all(s.root(), (x) => 'data-site-home' in x.props)[0];
  assert.deepEqual([home.tag, home.props.href, home.props.target, home.props.rel, text(home)], ['a', `${SITE}/`, '_blank', 'noopener noreferrer', '플러그인 더 찾기']);
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 로 끕니다/);
  assert.equal(all(s.root(), (x) => 'data-update-command' in x.props).length, 0, '새 버전이 없으면 설치 명령도 없다');

  s.click('close');
  assert.equal(s.line.hidden, true);
  assert.deepEqual(new Set(JSON.parse(s.storage.map.get(SEEN)!)), new Set(['rawdev.novel', 'aic.plan', 'maker.chart', 'maker.evil', 'maker.map']));
  await s.refresh();
  assert.equal(s.line.hidden, true, '닫은 것은 다시 보이지 않는다');
});

test('화면: 새 버전과 소식이 함께 있으면 한 줄에 함께 적는다. 이 컴퓨터의 등록 사이트에서 받은 플러그인 이름은 사이트 쪽 링크다', async () => {
  const s = load();
  s.storage.map.set(SEEN, JSON.stringify(['rawdev.novel']));
  s.state.answer = answer([item('rawdev.novel', 'Novel'), item('maker.map', 'Map')], {
    package: { current: '1.0.0', latest: '1.1.0' },
    plugins: [
      { id: 'rawdev.tree', current: '1.0.0', latest: '1.2.0', title: 'Tree', page: `${SITE}/plugins/rawdev.tree` },
      { id: 'acme.mssql', current: '1.0.0', latest: '1.1.0', title: 'MSSQL', place: 'the registry site http://192.168.0.20:8089' },
      { id: 'bad.page', current: '1.0.0', latest: '1.1.0', title: 'Bad', page: 'javascript:alert(1)' },
    ],
  });
  await s.refresh();
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), '새 버전이 있습니다: aicommunicator 1.1.0, 플러그인 3개. 등록 사이트의 새 플러그인: Map');
  assert.equal(toggle.props.title, '자세히 보기');
  s.click('toggle');
  const row = (id: string) => all(s.root(), (x) => x.props['data-update-plugin'] === id)[0];
  const tree = all(row('rawdev.tree'), (x) => x.tag === 'a')[0];
  assert.deepEqual([tree.props.href, tree.props.target, tree.props.rel, tree.props['data-update-page']], [`${SITE}/plugins/rawdev.tree`, '_blank', 'noopener noreferrer', 'rawdev.tree']);
  assert.equal(text(tree), 'Tree (rawdev.tree): 1.0.0 에서 1.2.0 로');
  assert.equal(all(row('acme.mssql'), (x) => x.tag === 'a').length, 0, '다른 곳에서 받은 것은 링크가 없다');
  assert.equal(all(row('bad.page'), (x) => x.tag === 'a').length, 0, 'http(s) 가 아닌 주소는 링크로 만들지 않는다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.map']);
  assert.ok(all(s.root(), (x) => 'data-update-command' in x.props).length > 0, '설치 명령은 그대로다');
  // 새 버전만 닫은 적이 있어도 새 소식이 있으면 소식만 보인다
  s.click('close');
  const before = s.state.answer as { package: unknown; plugins: unknown };
  s.state.answer = answer([item('maker.new', 'New')], { package: before.package, plugins: before.plugins });
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트의 새 플러그인: New');
});

test('화면: 영어 글. 소식만 있을 때와 함께 있을 때', async () => {
  const s = load('en');
  s.storage.map.set(SEEN, '[]');
  s.state.answer = answer([item('maker.map', 'Map'), item('maker.chart', 'Chart')]);
  await s.refresh();
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), 'New on the plugin site: Map, Chart');
  assert.equal(toggle.props.title, 'Show the new plugins');
  s.click('toggle');
  assert.equal(text(all(s.root(), (x) => 'data-site-home' in x.props)[0]), 'Find more plugins');
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 to turn it off/);
  s.state.answer = answer([item('maker.map', 'Map')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), 'New on the plugin site: Map');
});

test('화면: 틀린 모양의 소식은 쓰지 않는다. 확인을 껐으면 보이지 않고 본 것도 남기지 않는다', async () => {
  const s = load();
  s.storage.map.set(SEEN, '[]');
  // 사이트 처음 화면 주소가 http(s) 가 아니면 소식 전체를 쓰지 않는다
  s.state.answer = { ...answer([item('maker.map', 'Map')]), site: { checkedAt: 'x', home: 'javascript:alert(1)', items: [item('maker.map', 'Map')] } };
  await s.refresh();
  assert.equal(s.line.hidden, true);
  // 틀린 항목만 버린다
  s.state.answer = answer([{ id: 'maker.a', title: 'A', url: 'javascript:alert(1)' }, { id: 'maker.b', title: 7, url: `${SITE}/plugins/maker.b` }, null, item('maker.ok', 'OK')]);
  await s.refresh();
  s.click('toggle');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.ok']);

  const off = load();
  off.state.answer = { ok: true, off: true, checkedAt: null, package: null, plugins: [], site: null };
  await off.refresh();
  assert.equal(off.line.hidden, true);
  assert.equal(off.storage.map.has(SEEN), false);
  // 코어가 아직 소식을 읽지 못했으면(site 가 null) 처음 읽기로 치지 않는다
  off.state.answer = answer([]);
  (off.state.answer as { site: unknown }).site = null;
  await off.refresh();
  assert.equal(off.storage.map.has(SEEN), false);
  off.state.answer = answer([item('maker.map', 'Map')]);
  await off.refresh();
  assert.equal(off.line.hidden, true);
  assert.deepEqual(JSON.parse(off.storage.map.get(SEEN)!), ['maker.map']);
});

test('화면: localStorage 를 쓰지 못해도 이 화면에서 처음 읽은 것은 본 것으로 두고, 그 뒤 새것만 알리고 닫으면 이 화면에서 닫는다', async () => {
  const s = load('ko', fakeStorage(true));
  s.state.answer = answer([item('rawdev.novel', 'Novel')]);
  await s.refresh();
  assert.equal(s.line.hidden, true);
  s.state.answer = answer([item('maker.map', 'Map'), item('rawdev.novel', 'Novel')]);
  await s.refresh();
  assert.equal(s.line.hidden, false);
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트의 새 플러그인: Map');
  s.click('close');
  assert.equal(s.line.hidden, true);
  await s.refresh();
  assert.equal(s.line.hidden, true);
});

// ---- 사이트의 글(새소식과 공지) ----

const POSTS_SEEN = 'aic-site-posts-seen';
/** 코어가 주는 글 하나. 주소는 코어가 사이트 주소와 번호로 만든 것이다. */
const postOf = (id: number, kind: 'news' | 'notice', title: string, pinned = false) => ({ id, kind, title, url: `${SITE}/news/${id}`, pinned });
/** 글이 있는 응답. 플러그인 소식은 items 로 준다. */
const withPosts = (posts: unknown[], over: Record<string, unknown> = {}, items: unknown[] = []) => {
  const a = answer(items, over) as { site: Record<string, unknown> };
  return { ...a, site: { ...a.site, newsPage: `${SITE}/news`, posts } };
};
const seenPosts = (s: { storage: ReturnType<typeof fakeStorage> }) => JSON.parse(s.storage.map.get(POSTS_SEEN) ?? 'null');

test('화면: 사이트의 글. 처음 읽으면 새소식은 본 것으로 두고 고정된 공지는 보인다. 하나면 제목을 보이고, 펼치면 새 창 링크와 모든 소식 링크다. [닫기] 가 번호를 따로 남긴다', async () => {
  const s = load();
  s.state.answer = withPosts([postOf(11, 'notice', 'Security notice', true), postOf(12, 'news', 'AIC 1.20 is out'), postOf(10, 'notice', 'Old notice')]);
  await s.refresh();
  assert.equal(s.line.hidden, false, '고정된 공지는 처음에도 보인다');
  assert.deepEqual(seenPosts(s), [12, 10], '고정되지 않은 글은 본 것으로 둔다');
  assert.deepEqual(JSON.parse(s.storage.map.get(SEEN)!), [], '플러그인 소식의 본 것과 따로 남긴다');
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), '등록 사이트 공지: Security notice', '글이 하나면 그 제목을 보인다');
  assert.equal(toggle.props.title, '소식 보기', '글만 있으면 소식 보기다');
  assert.equal(all(s.root(), (x) => x.props['data-update'] === 'close')[0].props.title, '이 알림을 다시 보이지 않습니다', '[닫기] 의 설명');

  s.click('toggle');
  const links = all(s.root(), (x) => x.tag === 'a' && 'data-site-post-link' in x.props);
  assert.deepEqual(
    links.map((a) => [a.props['data-site-post-link'], a.props.href, a.props.target, a.props.rel, text(a)]),
    [['11', `${SITE}/news/11`, '_blank', 'noopener noreferrer', 'Security notice']],
    '아직 보지 않은 글만 새 창 링크로 보인다',
  );
  const row = all(s.root(), (x) => x.props['data-site-post'] === '11')[0];
  assert.equal(row.props['data-site-post-kind'], 'notice', '공지임을 적는다');
  assert.deepEqual(all(row, (x) => x.props.class === 'update-notice-mark').map(text), ['공지'], '공지 앞에 공지 표시가 있다');
  assert.equal(text(row), '공지 Security notice', '공지 표시와 제목');
  const page = all(s.root(), (x) => 'data-site-news-page' in x.props)[0];
  assert.deepEqual([page.tag, page.props.href, page.props.target, page.props.rel, text(page)], ['a', `${SITE}/news`, '_blank', 'noopener noreferrer', '모든 소식'], '모든 소식 링크');
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 로 끕니다/, '읽는 것과 끄는 법을 적는다');
  assert.equal(all(s.root(), (x) => 'data-update-command' in x.props).length, 0, '새 버전이 없으면 설치 명령도 없다');

  s.click('close');
  assert.equal(s.line.hidden, true, '닫으면 숨는다');
  assert.deepEqual(new Set(seenPosts(s)), new Set([10, 11, 12]), '닫으면 보인 글의 번호를 남긴다');
  await s.refresh();
  assert.equal(s.line.hidden, true, '닫은 글은 다시 보이지 않는다');

  // 새 글이 둘 생겼다. 제목은 사이트에서 온 글이라 태그처럼 보여도 글 노드 하나로만 들어간다
  const evil = '<img src=x onerror="alert(1)">Evil post';
  s.state.answer = withPosts([postOf(14, 'news', evil), postOf(13, 'news', 'Second post'), postOf(12, 'news', 'AIC 1.20 is out')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), `등록 사이트 소식: ${evil} | Second post`, '글이 여럿이면 수가 아니라 제목들을 잇는다');
  s.click('toggle');
  const evilLink = all(s.root(), (x) => x.props['data-site-post-link'] === '14')[0];
  assert.deepEqual(evilLink.children, [evil], '제목은 글 노드 하나로만 들어간다');
  assert.equal(all(all(s.root(), (x) => x.props['data-site-post'] === '14')[0], (x) => x.props.class === 'update-notice-mark').length, 0, '새소식에는 공지 표시가 없다');
  s.click('close');

  // 공지가 섞이면 수 뒤에 공지 포함을 적는다
  // 공지가 섞이면 공지를 앞에 두고 공지 표시를 붙인다(코어가 준 차례가 새소식 먼저여도)
  s.state.answer = withPosts([postOf(18, 'news', 'New video'), postOf(16, 'notice', 'Planned downtime'), postOf(15, 'news', 'Older video')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 소식: [공지] Planned downtime | New video | Older video', '공지를 앞에 두고 표시한다');
  // 하나뿐인 새소식은 소식이라고 적는다
  s.click('close');
  s.state.answer = withPosts([postOf(17, 'news', 'Only one')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 소식: Only one', '새소식 하나');
});

test('화면: 사이트의 글이 새 버전, 새 플러그인과 함께 있으면 한 줄에 함께 적고, 펼친 목록에 셋 다 있다', async () => {
  const s = load();
  s.storage.map.set(SEEN, '[]');
  s.storage.map.set(POSTS_SEEN, '[]');
  s.state.answer = withPosts([postOf(3, 'news', 'Hello')], { package: { current: '1.0.0', latest: '1.1.0' }, plugins: [] }, [item('maker.map', 'Map')]);
  await s.refresh();
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), '새 버전이 있습니다: aicommunicator 1.1.0. 등록 사이트의 새 플러그인: Map. 등록 사이트 소식: Hello', '한 줄에 함께 적는다');
  assert.equal(toggle.props.title, '자세히 보기', '여럿이면 자세히 보기다');
  s.click('toggle');
  assert.ok(all(s.root(), (x) => 'data-update-command' in x.props).length > 0, '설치 명령이 있다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.map'], '새 플러그인 링크가 있다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-post-link' in x.props).map((a) => a.props['data-site-post-link']), ['3'], '글 링크가 있다');
  // 새 버전과 새 플러그인을 닫아도 그 뒤의 새 글은 보인다
  s.click('close');
  const before = s.state.answer as { package: unknown };
  s.state.answer = withPosts([postOf(4, 'notice', 'Later notice'), postOf(3, 'news', 'Hello')], { package: before.package, plugins: [] }, [item('maker.map', 'Map')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 공지: Later notice', '닫은 것은 빼고 새 글만 보인다');
});

test('화면: 사이트의 글 영어', async () => {
  const s = load('en');
  s.storage.map.set(POSTS_SEEN, '[]');
  s.state.answer = withPosts([postOf(2, 'notice', 'Security notice', true)]);
  await s.refresh();
  const toggle = all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  assert.equal(text(toggle), 'Plugin site notice: Security notice', '공지 하나');
  assert.equal(toggle.props.title, 'Show the news', '글만 있을 때의 설명');
  s.click('toggle');
  assert.equal(text(all(s.root(), (x) => 'data-site-news-page' in x.props)[0]), 'All news', '모든 소식 링크');
  assert.deepEqual(all(s.root(), (x) => x.props.class === 'update-notice-mark').map(text), ['Notice'], '공지 표시');
  assert.match(text(s.root()), /Click a title to open the post on the site in a new window/, '목록 설명');
  s.state.answer = withPosts([postOf(4, 'news', 'A'), postOf(3, 'news', 'B')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), 'Plugin site news: A | B', '새소식 둘');
  s.state.answer = withPosts([postOf(6, 'notice', 'C'), postOf(5, 'news', 'D')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), 'Plugin site news: [Notice] C | D', '공지가 섞인 둘');
  s.state.answer = withPosts([postOf(7, 'news', 'Only one')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), 'Plugin site news: Only one', '새소식 하나');
});

test('화면: 틀린 글과 http(s) 가 아닌 주소는 쓰지 않는다. 글을 주지 않는 코어면 처음 읽기로 치지 않는다', async () => {
  const s = load();
  s.storage.map.set(POSTS_SEEN, '[]');
  s.state.answer = withPosts([
    { ...postOf(1, 'news', 'Script link'), url: 'javascript:alert(1)' },
    { ...postOf(2, 'news', 'String id'), id: '2' },
    { ...postOf(3, 'news', 'Zero id'), id: 0 },
    { ...postOf(4, 'news', 'Bad kind'), kind: 'evil' },
    { ...postOf(5, 'news', 'Number title'), title: 5 },
    null,
    postOf(6, 'news', 'OK'),
  ]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 소식: OK', '맞는 글 하나만 남는다');
  s.click('toggle');
  assert.deepEqual(all(s.root(), (x) => 'data-site-post-link' in x.props).map((a) => a.props.href), [`${SITE}/news/6`], '맞는 글의 링크만 있다');
  // 글 목록 쪽 주소가 http(s) 가 아니면 모든 소식 링크를 두지 않는다
  const bad = withPosts([postOf(7, 'news', 'Seven')]);
  bad.site.newsPage = 'javascript:alert(1)';
  s.state.answer = bad;
  await s.refresh();
  assert.equal(all(s.root(), (x) => 'data-site-news-page' in x.props).length, 0, '모든 소식 링크가 없다');
  assert.equal(all(s.root(), (x) => x.props['data-site-post-link'] === '7').length, 1, '글은 보인다');

  // 글을 주지 않는 코어(site 에 posts 가 없음)면 글의 처음 읽기로 치지 않는다. 그 뒤에 처음 받은 고정되지 않은 글은 본 것으로 둔다
  const old = load();
  old.state.answer = answer([item('maker.map', 'Map')]);
  await old.refresh();
  assert.equal(old.storage.map.has(POSTS_SEEN), false, '글의 처음 읽기로 치지 않는다');
  old.state.answer = withPosts([postOf(8, 'news', 'Eight')], {}, [item('maker.map', 'Map')]);
  await old.refresh();
  assert.equal(old.line.hidden, true, '처음 받은 새소식은 보이지 않는다');
  assert.deepEqual(seenPosts(old), [8], '처음 받은 새소식은 본 것으로 둔다');
});

test('화면: localStorage 를 쓰지 못해도 처음 읽을 때 고정된 공지만 보이고, 닫으면 이 화면에서 닫는다', async () => {
  const s = load('ko', fakeStorage(true));
  s.state.answer = withPosts([postOf(2, 'notice', 'Pinned', true), postOf(1, 'news', 'Plain')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 공지: Pinned', '고정된 공지만 보인다');
  s.click('close');
  assert.equal(s.line.hidden, true, '닫으면 숨는다');
  await s.refresh();
  assert.equal(s.line.hidden, true, '이 화면에서는 다시 보이지 않는다');
  s.state.answer = withPosts([postOf(3, 'news', 'New'), postOf(2, 'notice', 'Pinned', true), postOf(1, 'news', 'Plain')]);
  await s.refresh();
  assert.equal(text(all(s.root(), (x) => x.props['data-update'] === 'toggle')[0]), '등록 사이트 소식: New', '그 뒤의 새 글만 보인다');
});

test('화면: 공지가 있으면 줄의 글이 흐르는 칸에 들어간다. 새소식만 있으면 흐르지 않는다. 글은 한 번만 글 노드로 들어간다', async () => {
  const s = load();
  s.storage.map.set(POSTS_SEEN, '[]');
  const toggleOf = () => all(s.root(), (x) => x.props['data-update'] === 'toggle')[0];
  const tracks = () => all(s.root(), (x) => x.props['data-update'] === 'marquee');

  // 공지 하나. 제목은 태그처럼 보여도 글 노드 하나로만 들어간다
  const evil = '<img src=x onerror="alert(1)">Notice';
  s.state.answer = withPosts([postOf(2, 'notice', evil, true)]);
  await s.refresh();
  let toggle = toggleOf();
  assert.equal(toggle.props.class, 'update-toggle update-marquee', '공지가 있으면 흐르는 줄이다');
  assert.equal(tracks().length, 1, '흐르는 칸은 하나다');
  assert.equal(tracks()[0].tag, 'span');
  assert.equal(tracks()[0].props.class, 'update-marquee-track');
  assert.deepEqual(tracks()[0].children, [`등록 사이트 공지: ${evil}`], '글은 글 노드 하나로만 들어간다');
  assert.deepEqual(toggle.children, [tracks()[0]], '버튼 안에는 흐르는 칸 하나뿐이다');
  assert.equal(all(s.root(), (x) => 'aria-hidden' in x.props).length, 0, '글을 겹쳐 넣지 않으므로 숨긴 사본도 없다');
  assert.equal(text(toggle), `등록 사이트 공지: ${evil}`, '읽히는 글은 한 번이다');

  // 펼쳐도 흐름은 그대로다
  s.click('toggle');
  assert.equal(toggleOf().props.class, 'update-toggle update-marquee');
  s.click('toggle');

  // 공지가 섞인 여러 글도 흐른다
  s.state.answer = withPosts([postOf(4, 'notice', 'Downtime'), postOf(3, 'news', 'Video')]);
  await s.refresh();
  assert.equal(toggleOf().props.class, 'update-toggle update-marquee');
  assert.equal(text(toggleOf()), '등록 사이트 소식: [공지] Downtime | Video', '흐르는 줄에 제목이 다 있다');

  // 새 버전 알림과 함께여도 공지가 있으면 줄 전체가 흐른다
  s.click('close');
  s.state.answer = withPosts([postOf(6, 'notice', 'Again')], { package: { current: '1.0.0', latest: '1.2.0' }, plugins: [] });
  await s.refresh();
  assert.equal(toggleOf().props.class, 'update-toggle update-marquee');
  assert.equal(text(tracks()[0]), '새 버전이 있습니다: aicommunicator 1.2.0. 등록 사이트 공지: Again');
  s.click('close');

  // 새소식만 있으면 흐르지 않는다
  s.state.answer = withPosts([postOf(8, 'news', 'Plain one'), postOf(7, 'news', 'Plain two')]);
  await s.refresh();
  toggle = toggleOf();
  assert.equal(toggle.props.class, 'update-toggle', '새소식만 있으면 흐르지 않는다');
  assert.equal(tracks().length, 0);
  assert.deepEqual(toggle.children, ['등록 사이트 소식: Plain one | Plain two']);
  s.click('close');

  // 새 버전이나 새 플러그인만 있어도 흐르지 않는다
  s.storage.map.set(SEEN, '[]');
  s.state.answer = withPosts([], { package: { current: '1.0.0', latest: '1.3.0' }, plugins: [] }, [item('maker.map', 'Map')]);
  await s.refresh();
  assert.equal(toggleOf().props.class, 'update-toggle');
  assert.equal(tracks().length, 0);
});

test('화면: 흐르는 줄의 CSS. 줄 안에서만 흐르고, 마우스와 포커스에서 멈추고, 움직임을 줄이는 설정이면 흐르지 않는다', () => {
  const html = fs.readFileSync(new URL('index.html', DIR), 'utf8');
  assert.match(html, /@keyframes update-marquee \{ to \{ transform: translateX\(-100%\); \} \}/);
  assert.match(html, /#updateLine \.update-toggle \{[^}]*overflow: hidden;[^}]*white-space: nowrap;/, '흐르는 글은 줄의 너비 밖으로 나가지 않는다');
  assert.match(html, /#updateLine \.update-marquee-track \{[^}]*animation: update-marquee /);
  assert.match(html, /#updateLine:hover \.update-marquee-track, #updateLine:focus-within \.update-marquee-track \{ animation-play-state: paused; \}/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{ #updateLine \.update-marquee-track \{ display: inline; padding-left: 0; animation: none; \} \}/);
  assert.ok(!/<marquee/i.test(html) && !/['"]marquee['"]\s*,\s*\{/.test(UPDATE_LINE), '옛 marquee 요소를 쓰지 않는다');
  // 빠르기는 CSS 사용자 속성으로만 넣는다(style 속성 글을 짓지 않는다)
  assert.ok(!/setAttribute\(\s*['"]style['"]/.test(UPDATE_LINE), 'style 속성을 글로 넣지 않는다');
});

test('화면: 알림 줄의 코드는 innerHTML 을 쓰지 않는다(다른 사람이 쓴 이름이 들어간다)', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(UPDATE_LINE), '알림 줄에 HTML 로 넣는 코드가 없다');
});

test('화면: 플러그인 창 아래의 작은 링크 둘. 사이트의 처음 화면과 커뮤니티를 새 창으로 연다. 주소에 값을 붙이지 않는다', () => {
  const code = slice('/** 사람들이 묻고 답하는 곳(GitHub Discussions). */', '\nfunction renderPlugins() {');
  for (const language of ['ko', 'en'] as const) {
    const env = vm.createContext({ ...hostLang(language), lang: language, h: fakeH });
    vm.runInContext(`${code}\nthis.view = pluginLinksView;`, env);
    const view = (env as unknown as { view: (r: unknown) => FakeNode }).view;
    const links = all(view('https://aic.aiakiv.net/'), (x) => x.tag === 'a');
    assert.deepEqual(
      links.map((a) => [text(a), a.props.href, a.props.target, a.props.rel]),
      [
        [language === 'ko' ? '플러그인 더 찾기' : 'Find more plugins', 'https://aic.aiakiv.net/', '_blank', 'noopener noreferrer'],
        [language === 'ko' ? '커뮤니티' : 'Community', 'https://github.com/rawdev/aicommunicator/discussions', '_blank', 'noopener noreferrer'],
      ],
    );
    for (const a of links) assert.ok(!a.props.href.includes('?'), a.props.href);
    // 사이트 주소가 http(s) 가 아니면 커뮤니티만 둔다
    assert.deepEqual(all(view('file:///etc'), (x) => x.tag === 'a').map((a) => 'data-community' in a.props), [true]);
    assert.deepEqual(all(view(undefined), (x) => x.tag === 'a').map((a) => 'data-community' in a.props), [true]);
  }
});
