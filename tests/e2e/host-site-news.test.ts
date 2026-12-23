// 새 버전 알림 줄의 등록 사이트 소식(rawdev 2026-12-15, aic-registry 의 return-visits-plan 2절)과 사이트 글(새소식과 공지, rawdev 2026-12-16)을
// host.js 의 조각을 가짜 화면 함수로 돌려 본다. GET /api/updates 의 site 를 받아 최근 것(고정된 공지는 고정된 동안, 글과 새 플러그인은 올린 지 14일
// 안)을 늘 흐르는 글로 보이는지(rawdev 2026-12-16 "main 화면 상단에 marquee로 보여야해"), 처음 읽은 것을 본 것으로 두지 않는지, [닫기] 가 그때 보인
// 것만 새 열쇠(aic-site-news-closed, aic-site-posts-closed)에 남기고 새 글이나 새 플러그인이 생기면 다시 보이는지, 보일 것이 없어도 줄의 오른쪽 끝에
// 링크 셋(플러그인 더 찾기, 커뮤니티, 모든 소식)이 남는지, 이름과 제목이 글로만 들어가는지, 흐르는 빠르기가 초당 40px 쯤인지, 움직임을 줄이는 설정에서도
// 흐르는지를 본다. 플러그인 창 아래의 작은 링크 둘(플러그인 더 찾기, 커뮤니티)도 본다. aic watch 가 꺼졌을 때 줄의 맨 앞에 흐르는 경고(rawdev
// 2026-12-17)도 본다.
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
/** 닫은 사이트 소식(플러그인 id)과 닫은 사이트 글(번호)의 열쇠. */
const NEWS_CLOSED = 'aic-site-news-closed';
const POSTS_CLOSED = 'aic-site-posts-closed';
const SITE = 'https://aic.example.test';
const COMMUNITY = 'https://github.com/rawdev/aicommunicator/discussions';
const DAY = 24 * 60 * 60 * 1000;
/** 지금에서 days 날 전의 때(ISO). 음수면 앞날이다. */
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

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

/** 알림 줄을 가짜 화면 함수로 띄운다. answer 를 바꾸고 refresh() 를 부르면 코어의 다음 답을 읽는다. remote 면 원격 화면이다. */
function load(language: 'ko' | 'en' = 'ko', storage = fakeStorage(), remote = false) {
  const line = {
    hidden: true,
    children: [] as FakeNode[],
    replaceChildren(...n: FakeNode[]) {
      this.children = n;
    },
    querySelector: () => null,
  };
  const state = { answer: null as unknown, calls: 0, status: [] as unknown[][] };
  const l = hostLang(language);
  const env = vm.createContext({
    ...l,
    lang: language,
    h: fakeH,
    button: fakeButton,
    copyRow: () => null,
    localScreen: () => !remote,
    api: async () => {
      state.calls += 1;
      return state.answer;
    },
    localStorage: storage,
    COMMUNITY_URL: COMMUNITY,
    window: { addEventListener: () => undefined },
    document: { getElementById: (id: string) => (id === 'updateLine' ? line : null) },
    // 상태 줄. aic watch 꺼짐 경고를 누르면 그 글을 다 보인다
    setStatus: (...a: unknown[]) => state.status.push(a),
  });
  vm.runInContext(`${UPDATE_LINE}\nthis.refresh = refreshUpdates;\nthis.noteWatchOff = noteWatchOff;`, env);
  const refresh = (env as unknown as { refresh: () => Promise<void> }).refresh;
  // 눈 표시가 "꺼짐" 이면 그 글을, 아니면 null 을 넣는다(renderWatchState)
  const watchOff = (env as unknown as { noteWatchOff: (text: string | null) => void }).noteWatchOff;
  const root = () => fakeH('div', null, ...line.children);
  const find = (mark: string) => all(root(), (x) => x.props['data-update'] === mark)[0];
  const click = (mark: string) => {
    const b = find(mark);
    assert.ok(b, `[data-update=${mark}] 가 있다`);
    b.props.on.click();
  };
  const lineText = () => (find('toggle') ? text(find('toggle')) : null);
  const links = () => all(root(), (x) => x.tag === 'a' && 'data-update-link' in x.props).map((a) => [a.props['data-update-link'], text(a), a.props.href, a.props.target, a.props.rel]);
  return { line, state, refresh, watchOff, root, find, click, lineText, links, storage, env };
}

const item = (id: string, title: string, days = 1) => ({ id, title, url: `${SITE}/plugins/${id}`, publishedAt: ago(days) });
/** 코어가 주는 글 하나. 주소는 코어가 사이트 주소와 번호로 만든 것이다. */
const postOf = (id: number, kind: 'news' | 'notice', title: string, pinned = false, days = 1) => ({ id, kind, title, url: `${SITE}/news/${id}`, pinned, publishedAt: ago(days) });
/** 사이트 소식이 있는 응답. 글(posts)과 글 목록 쪽 주소도 준다. */
const answer = (items: unknown[], over: Record<string, unknown> = {}, posts: unknown[] = []) => ({
  ok: true,
  off: false,
  checkedAt: '2026-12-15T00:00:00.000Z',
  package: null,
  plugins: [],
  site: { checkedAt: '2026-12-15T00:00:00.000Z', home: `${SITE}/`, items, newsPage: `${SITE}/news`, posts },
  ...over,
});
const closedOf = (s: { storage: ReturnType<typeof fakeStorage> }, key: string) => JSON.parse(s.storage.map.get(key) ?? 'null');

test('화면: 처음 읽어도 최근 14일 안의 새 플러그인과 글, 고정된 공지가 흐르는 줄에 보인다. 읽기만 해서는 아무것도 남기지 않는다', async () => {
  const s = load();
  s.state.answer = answer(
    [item('rawdev.novel', 'Novel', 1), item('aic.plan', 'Plan', 13), item('maker.chart', 'Old chart', 15)],
    {},
    [postOf(11, 'notice', 'Security notice', true, 30), postOf(12, 'news', 'AIC 1.20 is out', false, 2), postOf(10, 'notice', 'Old notice', false, 20)],
  );
  await s.refresh();
  assert.equal(s.line.hidden, false, '처음 읽은 것도 최근 것이면 보인다');
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Novel, Plan. 등록 사이트 소식: [공지] Security notice | AIC 1.20 is out', '14일이 지난 것은 빼고, 고정된 공지는 오래되어도 보인다');
  assert.equal(s.storage.map.size, 0, '읽기만 해서는 본 것으로 남기지 않는다');
  // 다시 읽어도 그대로 보인다
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Novel, Plan. 등록 사이트 소식: [공지] Security notice | AIC 1.20 is out');
  assert.equal(s.find('toggle').props.class, 'update-toggle update-marquee', '보일 것이 있으면 늘 흐른다');
});

test('화면: 예전 열쇠(aic-site-news-seen, aic-site-posts-seen)는 쓰지 않는다. 처음 읽을 때 모두 넣어 두었던 값이라 지금의 소식을 숨기지 않는다', async () => {
  const s = load();
  s.storage.map.set('aic-site-news-seen', JSON.stringify(['rawdev.novel']));
  s.storage.map.set('aic-site-posts-seen', JSON.stringify([12]));
  s.state.answer = answer([item('rawdev.novel', 'Novel')], {}, [postOf(12, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Novel. 등록 사이트 소식: Hello');
});

test('화면: 14일의 경계와 시계가 어긋난 때. 올린 때를 읽지 못하면 최근 것으로 보지 않는다', async () => {
  const s = load();
  s.state.answer = answer(
    [
      item('maker.d13', 'Thirteen days', 13.9),
      item('maker.d15', 'Fifteen days', 14.1),
      item('maker.soon', 'Half a day ahead', -0.5),
      item('maker.far', 'Three days ahead', -3),
      { ...item('maker.notime', 'No time'), publishedAt: undefined },
      { ...item('maker.badtime', 'Bad time'), publishedAt: 'soon' },
    ],
    {},
    [
      postOf(1, 'news', 'Fresh news', false, 13.9),
      postOf(2, 'news', 'Stale news', false, 14.1),
      postOf(3, 'notice', 'Unpinned fresh notice', false, 3),
      { ...postOf(4, 'notice', 'Pinned without time', true), publishedAt: undefined },
      { ...postOf(5, 'news', 'News without time'), publishedAt: undefined },
    ],
  );
  await s.refresh();
  assert.equal(
    s.lineText(),
    '등록 사이트의 새 플러그인: Thirteen days, Half a day ahead. 등록 사이트 소식: [공지] Unpinned fresh notice | [공지] Pinned without time | Fresh news',
    '14일 안과 하루 안의 앞날만 최근 것이다. 고정된 공지는 때와 상관없이 보인다',
  );
});

test('화면: [닫기] 는 그때 보인 것만 남기고 링크는 남는다. 새 글이나 새 플러그인이 생기면 다시 흐른다', async () => {
  const s = load();
  s.state.answer = answer([item('rawdev.novel', 'Novel'), item('maker.chart', 'Old chart', 20)], {}, [postOf(12, 'news', 'Hello'), postOf(9, 'news', 'Old post', false, 30)]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Novel. 등록 사이트 소식: Hello');
  s.click('close');
  assert.deepEqual(closedOf(s, NEWS_CLOSED), ['rawdev.novel'], '보인 플러그인만 남긴다(14일이 지난 것은 남기지 않는다)');
  assert.deepEqual(closedOf(s, POSTS_CLOSED), [12], '보인 글만 남긴다');
  assert.equal(s.line.hidden, false, '줄은 숨지 않고 링크가 남는다');
  assert.equal(s.lineText(), null, '흐르는 글은 없다');
  assert.equal(s.find('close'), undefined, '닫을 것이 없으면 [닫기] 도 없다');
  assert.deepEqual(s.links().map((x) => x[0]), ['plugins', 'community', 'news']);
  await s.refresh();
  assert.equal(s.lineText(), null, '닫은 것은 다시 읽어도 보이지 않는다');

  // 새 플러그인이 생기면 그것만 다시 흐른다
  s.state.answer = answer([item('maker.map', 'Map', 0), item('rawdev.novel', 'Novel')], {}, [postOf(12, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Map');
  assert.equal(s.find('toggle').props.class, 'update-toggle update-marquee');
  s.click('close');
  assert.deepEqual(closedOf(s, NEWS_CLOSED), ['rawdev.novel', 'maker.map']);
  // 새 글이 생겨도 다시 흐른다
  s.state.answer = answer([item('maker.map', 'Map', 0), item('rawdev.novel', 'Novel')], {}, [postOf(13, 'notice', 'Downtime'), postOf(12, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 공지: Downtime');
});

test('화면: 닫은 글 번호는 오래된 것부터 버려 200 개까지 남긴다', async () => {
  const s = load();
  s.storage.map.set(POSTS_CLOSED, JSON.stringify(Array.from({ length: 200 }, (_, i) => i + 1)));
  s.state.answer = answer([], {}, [postOf(500, 'news', 'New one')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 소식: New one');
  s.click('close');
  const kept = closedOf(s, POSTS_CLOSED) as number[];
  assert.equal(kept.length, 200);
  assert.equal(kept[0], 2, '가장 오래된 것을 버린다');
  assert.equal(kept.at(-1), 500, '방금 닫은 것이 끝에 있다');
});

test('화면: 보일 소식이 없어도 사이트 소식을 주는 코어면 줄이 링크 셋으로 남는다. 링크는 새 창이고 값을 붙이지 않는다. 사이트 소식이 없으면 숨긴다', async () => {
  const s = load();
  s.state.answer = answer([item('maker.chart', 'Old chart', 30)]);
  await s.refresh();
  assert.equal(s.line.hidden, false, '줄을 숨기지 않는다');
  assert.equal(s.lineText(), null);
  assert.deepEqual(s.links(), [
    ['plugins', '플러그인 더 찾기', `${SITE}/`, '_blank', 'noopener noreferrer'],
    ['community', '커뮤니티', COMMUNITY, '_blank', 'noopener noreferrer'],
    ['news', '모든 소식', `${SITE}/news`, '_blank', 'noopener noreferrer'],
  ]);
  for (const [, , href] of s.links()) assert.ok(!String(href).includes('?'), `주소에 값을 붙이지 않는다: ${href}`);
  // 글 목록 쪽 주소가 없거나 http(s) 가 아니면 모든 소식 링크가 없다
  const noPage = answer([]);
  (noPage.site as Record<string, unknown>).newsPage = 'javascript:alert(1)';
  s.state.answer = noPage;
  await s.refresh();
  assert.deepEqual(s.links().map((x) => x[0]), ['plugins', 'community']);

  // 링크는 흐르는 칸 밖, [닫기] 다음(줄의 오른쪽 끝)에 있다
  s.state.answer = answer([item('maker.map', 'Map')]);
  await s.refresh();
  const head = s.root().children[0] as FakeNode;
  assert.deepEqual(head.children.map((c) => (c as FakeNode).props['data-update']), ['toggle', 'close', 'links']);
  assert.equal(all(s.find('marquee'), (x) => x.tag === 'a').length, 0, '흐르는 칸 안에는 링크가 없다');

  // 사이트 소식이 없는 코어(확인을 껐거나 아직 읽지 못함)면 예전처럼 숨긴다
  s.state.answer = { ...answer([]), site: null };
  await s.refresh();
  assert.equal(s.line.hidden, true);
  s.state.answer = { ok: true, off: true, checkedAt: null, package: null, plugins: [], site: null };
  await s.refresh();
  assert.equal(s.line.hidden, true, '확인을 껐으면 숨긴다');
  // 새 버전만 있고 사이트 소식이 없으면 링크 없이 새 버전만 보인다
  s.state.answer = { ...answer([]), site: null, package: { current: '1.0.0', latest: '1.1.0' } };
  await s.refresh();
  assert.equal(s.lineText(), '새 버전이 있습니다: aicommunicator 1.1.0');
  assert.deepEqual(s.links(), []);
});

test('화면: 원격 화면도 소식을 읽고 같은 줄을 보인다(코어가 원격에는 새 버전과 설치 명령을 싣지 않는다)', async () => {
  const s = load('ko', fakeStorage(), true);
  s.state.answer = answer([item('maker.map', 'Map')], {}, [postOf(3, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.state.calls, 1, '원격 화면도 코어에 묻는다');
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Map. 등록 사이트 소식: Hello');
  assert.deepEqual(s.links().map((x) => x[0]), ['plugins', 'community', 'news']);
  assert.ok(!/localScreen\(\)/.test(slice('async function refreshUpdates() {', '\n}\n')), '읽기 함수가 원격 화면을 거르지 않는다');
});

test('화면: 새 버전과 소식이 함께 있으면 한 줄에 함께 적는다. 이 컴퓨터의 등록 사이트에서 받은 플러그인 이름은 사이트 쪽 링크다', async () => {
  const s = load();
  s.state.answer = answer([item('maker.map', 'Map')], {
    package: { current: '1.0.0', latest: '1.1.0' },
    plugins: [
      { id: 'rawdev.tree', current: '1.0.0', latest: '1.2.0', title: 'Tree', page: `${SITE}/plugins/rawdev.tree` },
      { id: 'acme.mssql', current: '1.0.0', latest: '1.1.0', title: 'MSSQL', place: 'the registry site http://192.168.0.20:8089' },
      { id: 'bad.page', current: '1.0.0', latest: '1.1.0', title: 'Bad', page: 'javascript:alert(1)' },
    ],
  });
  await s.refresh();
  assert.equal(s.lineText(), '새 버전이 있습니다: aicommunicator 1.1.0, 플러그인 3개. 등록 사이트의 새 플러그인: Map');
  assert.equal(s.find('toggle').props.title, '자세히 보기');
  s.click('toggle');
  const row = (id: string) => all(s.root(), (x) => x.props['data-update-plugin'] === id)[0];
  const tree = all(row('rawdev.tree'), (x) => x.tag === 'a')[0];
  assert.deepEqual([tree.props.href, tree.props.target, tree.props.rel, tree.props['data-update-page']], [`${SITE}/plugins/rawdev.tree`, '_blank', 'noopener noreferrer', 'rawdev.tree']);
  assert.equal(text(tree), 'Tree (rawdev.tree): 1.0.0 에서 1.2.0 로');
  assert.equal(all(row('acme.mssql'), (x) => x.tag === 'a').length, 0, '다른 곳에서 받은 것은 링크가 없다');
  assert.equal(all(row('bad.page'), (x) => x.tag === 'a').length, 0, 'http(s) 가 아닌 주소는 링크로 만들지 않는다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.map']);
  assert.ok(all(s.root(), (x) => 'data-update-command' in x.props).length > 0, '설치 명령은 그대로다');
  // [닫기] 는 새 버전과 소식을 함께 닫는다. 그 뒤 새 소식이 생기면 소식만 보인다
  s.click('close');
  assert.deepEqual(closedOf(s, 'aic-updates-closed'), ['aicommunicator@1.1.0', 'rawdev.tree@1.2.0', 'acme.mssql@1.1.0', 'bad.page@1.1.0']);
  const before = s.state.answer as { package: unknown; plugins: unknown };
  s.state.answer = answer([item('maker.new', 'New'), item('maker.map', 'Map')], { package: before.package, plugins: before.plugins });
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: New');
});

test('화면: 새 플러그인은 이름이 글로만 들어가고, 펼치면 이름마다 새 창 링크와 사이트 처음 화면 링크다', async () => {
  const s = load();
  const evil = '<img src=x onerror="alert(1)">Evil';
  s.state.answer = answer([item('maker.evil', evil), item('maker.map', 'Map')]);
  await s.refresh();
  const toggle = s.find('toggle');
  assert.equal(text(toggle), `등록 사이트의 새 플러그인: ${evil}, Map`, '수가 아니라 이름을 적는다');
  assert.deepEqual(s.find('marquee').children, [`등록 사이트의 새 플러그인: ${evil}, Map`], '줄의 이름은 글 노드 하나로만 들어간다');
  assert.equal(toggle.props.title, '새 플러그인 보기');
  assert.equal(s.find('body'), undefined, '처음에는 접혀 있다');
  s.click('toggle');
  const links = all(s.root(), (x) => x.tag === 'a' && 'data-site-news-link' in x.props);
  assert.deepEqual(
    links.map((a) => [a.props['data-site-news-link'], a.props.href, a.props.target, a.props.rel]),
    [
      ['maker.evil', `${SITE}/plugins/maker.evil`, '_blank', 'noopener noreferrer'],
      ['maker.map', `${SITE}/plugins/maker.map`, '_blank', 'noopener noreferrer'],
    ],
  );
  assert.deepEqual(links[0].children, [evil], '이름은 글 노드 하나로만 들어간다(태그로 풀리지 않는다)');
  assert.equal(text(all(s.root(), (x) => x.props['data-site-news'] === 'maker.evil')[0]), `${evil} (maker.evil)`);
  const home = all(s.root(), (x) => 'data-site-home' in x.props)[0];
  assert.deepEqual([home.tag, home.props.href, home.props.target, home.props.rel, text(home)], ['a', `${SITE}/`, '_blank', 'noopener noreferrer', '플러그인 더 찾기']);
  assert.match(text(s.root()), /등록 사이트에 14일 안에 올라온 플러그인입니다\./);
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 로 끕니다/);
  assert.equal(all(s.root(), (x) => 'data-update-command' in x.props).length, 0, '새 버전이 없으면 설치 명령도 없다');
});

test('화면: 영어 글. 소식만 있을 때와 링크 셋', async () => {
  const s = load('en');
  s.state.answer = answer([item('maker.map', 'Map'), item('maker.chart', 'Chart')]);
  await s.refresh();
  assert.equal(s.lineText(), 'New on the plugin site: Map, Chart');
  assert.equal(s.find('toggle').props.title, 'Show the new plugins');
  assert.deepEqual(s.links().map((x) => x[1]), ['Find more plugins', 'Community', 'All news']);
  s.click('toggle');
  assert.equal(text(all(s.root(), (x) => 'data-site-home' in x.props)[0]), 'Find more plugins');
  assert.match(text(s.root()), /published on the plugin site in the last 14 days/);
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 to turn it off/);
  s.state.answer = answer([item('maker.map', 'Map')]);
  await s.refresh();
  assert.equal(s.lineText(), 'New on the plugin site: Map');
});

test('화면: 틀린 모양의 소식은 쓰지 않는다', async () => {
  const s = load();
  // 사이트 처음 화면 주소가 http(s) 가 아니면 소식 전체를 쓰지 않는다(링크도 없다)
  s.state.answer = { ...answer([item('maker.map', 'Map')]), site: { checkedAt: 'x', home: 'javascript:alert(1)', items: [item('maker.map', 'Map')] } };
  await s.refresh();
  assert.equal(s.line.hidden, true);
  // 틀린 항목만 버린다
  s.state.answer = answer([{ id: 'maker.a', title: 'A', url: 'javascript:alert(1)', publishedAt: ago(1) }, { id: 'maker.b', title: 7, url: `${SITE}/plugins/maker.b`, publishedAt: ago(1) }, null, item('maker.ok', 'OK')]);
  await s.refresh();
  s.click('toggle');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.ok']);
});

test('화면: localStorage 를 쓰지 못해도 소식은 보이고, 닫으면 이 화면에서 닫는다', async () => {
  const s = load('ko', fakeStorage(true));
  s.state.answer = answer([item('rawdev.novel', 'Novel')], {}, [postOf(2, 'notice', 'Pinned', true, 40), postOf(1, 'news', 'Plain')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Novel. 등록 사이트 소식: [공지] Pinned | Plain');
  s.click('close');
  assert.equal(s.lineText(), null, '닫으면 흐르는 글이 없다');
  await s.refresh();
  assert.equal(s.lineText(), null, '이 화면에서는 다시 보이지 않는다');
  s.state.answer = answer([item('maker.map', 'Map'), item('rawdev.novel', 'Novel')], {}, [postOf(3, 'news', 'New'), postOf(2, 'notice', 'Pinned', true, 40), postOf(1, 'news', 'Plain')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트의 새 플러그인: Map. 등록 사이트 소식: New', '그 뒤의 새것만 보인다');
});

// ---- 사이트의 글(새소식과 공지) ----

test('화면: 사이트의 글. 하나면 제목을 보이고, 펼치면 새 창 링크와 모든 소식 링크다. [닫기] 가 번호를 따로 남긴다', async () => {
  const s = load();
  s.state.answer = answer([], {}, [postOf(11, 'notice', 'Security notice', true)]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 공지: Security notice', '글이 하나면 그 제목을 보인다');
  assert.equal(s.find('toggle').props.title, '소식 보기', '글만 있으면 소식 보기다');
  assert.equal(s.find('close').props.title, '이 알림을 다시 보이지 않습니다', '[닫기] 의 설명');

  s.click('toggle');
  const links = all(s.root(), (x) => x.tag === 'a' && 'data-site-post-link' in x.props);
  assert.deepEqual(links.map((a) => [a.props['data-site-post-link'], a.props.href, a.props.target, a.props.rel, text(a)]), [['11', `${SITE}/news/11`, '_blank', 'noopener noreferrer', 'Security notice']]);
  const row = all(s.root(), (x) => x.props['data-site-post'] === '11')[0];
  assert.equal(row.props['data-site-post-kind'], 'notice', '공지임을 적는다');
  assert.deepEqual(all(row, (x) => x.props.class === 'update-notice-mark').map(text), ['공지'], '공지 앞에 공지 표시가 있다');
  assert.equal(text(row), '공지 Security notice', '공지 표시와 제목');
  const page = all(s.root(), (x) => 'data-site-news-page' in x.props)[0];
  assert.deepEqual([page.tag, page.props.href, page.props.target, page.props.rel, text(page)], ['a', `${SITE}/news`, '_blank', 'noopener noreferrer', '모든 소식'], '모든 소식 링크');
  assert.match(text(s.root()), /AIC_NO_UPDATE_CHECK=1 로 끕니다/, '읽는 것과 끄는 법을 적는다');

  s.click('close');
  assert.deepEqual(closedOf(s, POSTS_CLOSED), [11], '닫으면 보인 글의 번호를 남긴다');
  assert.equal(s.storage.map.has(NEWS_CLOSED), false, '플러그인 소식의 닫은 것과 따로 남긴다');

  // 새 글이 둘 생겼다. 제목은 사이트에서 온 글이라 태그처럼 보여도 글 노드 하나로만 들어간다
  const evil = '<img src=x onerror="alert(1)">Evil post';
  s.state.answer = answer([], {}, [postOf(11, 'notice', 'Security notice', true), postOf(14, 'news', evil), postOf(13, 'news', 'Second post')]);
  await s.refresh();
  assert.equal(s.lineText(), `등록 사이트 소식: ${evil} | Second post`, '글이 여럿이면 수가 아니라 제목들을 잇는다');
  s.click('toggle');
  assert.deepEqual(all(s.root(), (x) => x.props['data-site-post-link'] === '14')[0].children, [evil], '제목은 글 노드 하나로만 들어간다');
  assert.equal(all(all(s.root(), (x) => x.props['data-site-post'] === '14')[0], (x) => x.props.class === 'update-notice-mark').length, 0, '새소식에는 공지 표시가 없다');
  s.click('close');

  // 공지가 섞이면 공지를 앞에 두고 공지 표시를 붙인다(코어가 준 차례가 새소식 먼저여도)
  s.state.answer = answer([], {}, [postOf(18, 'news', 'New video'), postOf(16, 'notice', 'Planned downtime'), postOf(15, 'news', 'Older video')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 소식: [공지] Planned downtime | New video | Older video', '공지를 앞에 두고 표시한다');
  s.click('close');
  s.state.answer = answer([], {}, [postOf(17, 'news', 'Only one')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 소식: Only one', '새소식 하나');
});

test('화면: 사이트의 글이 새 버전, 새 플러그인과 함께 있으면 한 줄에 함께 적고, 펼친 목록에 셋 다 있다', async () => {
  const s = load();
  s.state.answer = answer([item('maker.map', 'Map')], { package: { current: '1.0.0', latest: '1.1.0' }, plugins: [] }, [postOf(3, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.lineText(), '새 버전이 있습니다: aicommunicator 1.1.0. 등록 사이트의 새 플러그인: Map. 등록 사이트 소식: Hello', '한 줄에 함께 적는다');
  assert.equal(s.find('toggle').props.title, '자세히 보기', '여럿이면 자세히 보기다');
  s.click('toggle');
  assert.ok(all(s.root(), (x) => 'data-update-command' in x.props).length > 0, '설치 명령이 있다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-news-link' in x.props).map((a) => a.props['data-site-news-link']), ['maker.map'], '새 플러그인 링크가 있다');
  assert.deepEqual(all(s.root(), (x) => 'data-site-post-link' in x.props).map((a) => a.props['data-site-post-link']), ['3'], '글 링크가 있다');
  // 새 버전과 새 플러그인을 닫아도 그 뒤의 새 글은 보인다
  s.click('close');
  const before = s.state.answer as { package: unknown };
  s.state.answer = answer([item('maker.map', 'Map')], { package: before.package, plugins: [] }, [postOf(4, 'notice', 'Later notice'), postOf(3, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 공지: Later notice', '닫은 것은 빼고 새 글만 보인다');
});

test('화면: 사이트의 글 영어', async () => {
  const s = load('en');
  s.state.answer = answer([], {}, [postOf(2, 'notice', 'Security notice', true)]);
  await s.refresh();
  assert.equal(s.lineText(), 'Plugin site notice: Security notice', '공지 하나');
  assert.equal(s.find('toggle').props.title, 'Show the news', '글만 있을 때의 설명');
  s.click('toggle');
  assert.equal(text(all(s.root(), (x) => 'data-site-news-page' in x.props)[0]), 'All news', '모든 소식 링크');
  assert.deepEqual(all(s.root(), (x) => x.props.class === 'update-notice-mark').map(text), ['Notice'], '공지 표시');
  assert.match(text(s.root()), /Click a title to open the post on the site in a new window/, '목록 설명');
  s.state.answer = answer([], {}, [postOf(4, 'news', 'A'), postOf(3, 'news', 'B')]);
  await s.refresh();
  assert.equal(s.lineText(), 'Plugin site news: A | B', '새소식 둘');
  s.state.answer = answer([], {}, [postOf(6, 'notice', 'C'), postOf(5, 'news', 'D')]);
  await s.refresh();
  assert.equal(s.lineText(), 'Plugin site news: [Notice] C | D', '공지가 섞인 둘');
});

test('화면: 틀린 글과 http(s) 가 아닌 주소는 쓰지 않는다. 글을 주지 않는 코어면 글이 없을 뿐이다', async () => {
  const s = load();
  s.state.answer = answer([], {}, [
    { ...postOf(1, 'news', 'Script link'), url: 'javascript:alert(1)' },
    { ...postOf(2, 'news', 'String id'), id: '2' },
    { ...postOf(3, 'news', 'Zero id'), id: 0 },
    { ...postOf(4, 'news', 'Bad kind'), kind: 'evil' },
    { ...postOf(5, 'news', 'Number title'), title: 5 },
    null,
    postOf(6, 'news', 'OK'),
  ]);
  await s.refresh();
  assert.equal(s.lineText(), '등록 사이트 소식: OK', '맞는 글 하나만 남는다');
  s.click('toggle');
  assert.deepEqual(all(s.root(), (x) => 'data-site-post-link' in x.props).map((a) => a.props.href), [`${SITE}/news/6`], '맞는 글의 링크만 있다');
  // 글 목록 쪽 주소가 http(s) 가 아니면 모든 소식 링크를 두지 않는다
  const bad = answer([], {}, [postOf(7, 'news', 'Seven')]);
  (bad.site as Record<string, unknown>).newsPage = 'javascript:alert(1)';
  s.state.answer = bad;
  await s.refresh();
  assert.equal(all(s.root(), (x) => 'data-site-news-page' in x.props).length, 0, '모든 소식 링크가 없다');
  assert.equal(all(s.root(), (x) => x.props['data-site-post-link'] === '7').length, 1, '글은 보인다');

  // 글을 주지 않는 코어(site 에 posts 가 없음)면 플러그인 소식만 보인다
  const old = load();
  const noPosts = answer([item('maker.map', 'Map')]);
  delete (noPosts.site as Record<string, unknown>).posts;
  old.state.answer = noPosts;
  await old.refresh();
  assert.equal(old.lineText(), '등록 사이트의 새 플러그인: Map');
});

test('화면: 보일 것이 있으면 줄의 글이 늘 흐르는 칸에 들어간다. 글은 한 번만 글 노드로 들어간다', async () => {
  const s = load();
  const tracks = () => all(s.root(), (x) => x.props['data-update'] === 'marquee');
  const check = (expected: string, why: string) => {
    const toggle = s.find('toggle');
    assert.equal(toggle.props.class, 'update-toggle update-marquee', why);
    assert.equal(tracks().length, 1, `흐르는 칸은 하나다: ${why}`);
    assert.equal(tracks()[0].tag, 'span');
    assert.equal(tracks()[0].props.class, 'update-marquee-track');
    assert.deepEqual(tracks()[0].children, [expected], `글은 글 노드 하나로만 들어간다: ${why}`);
    assert.deepEqual(toggle.children, [tracks()[0]], '버튼 안에는 흐르는 칸 하나뿐이다');
    assert.equal(all(s.root(), (x) => 'aria-hidden' in x.props).length, 0, '글을 겹쳐 넣지 않으므로 숨긴 사본도 없다');
    assert.equal(text(toggle), expected, '읽히는 글은 한 번이다');
  };

  const evil = '<img src=x onerror="alert(1)">Notice';
  s.state.answer = answer([], {}, [postOf(2, 'notice', evil, true)]);
  await s.refresh();
  check(`등록 사이트 공지: ${evil}`, '공지');
  // 펼쳐도 흐름은 그대로다
  s.click('toggle');
  assert.equal(s.find('toggle').props.class, 'update-toggle update-marquee');
  s.click('toggle');
  s.click('close');

  // 새소식만 있어도 흐른다
  s.state.answer = answer([], {}, [postOf(8, 'news', 'Plain one'), postOf(7, 'news', 'Plain two')]);
  await s.refresh();
  check('등록 사이트 소식: Plain one | Plain two', '새소식만');
  s.click('close');

  // 새 플러그인만 있어도 흐른다
  s.state.answer = answer([item('maker.map', 'Map')]);
  await s.refresh();
  check('등록 사이트의 새 플러그인: Map', '새 플러그인만');
  s.click('close');

  // 새 버전만 있어도 흐른다
  s.state.answer = answer([], { package: { current: '1.0.0', latest: '1.3.0' }, plugins: [] });
  await s.refresh();
  check('새 버전이 있습니다: aicommunicator 1.3.0', '새 버전만');
});

test('화면: 흐르는 빠르기는 초당 40px 쯤이고 처음에는 글이 왼쪽 끝에서 시작한다. 창의 너비가 바뀌면 다시 맞춘다', () => {
  const props = new Map<string, string>();
  const track = { offsetWidth: 1200, parentElement: { clientWidth: 800 }, style: { setProperty: (k: string, v: string) => props.set(k, v) } };
  const resize: unknown[] = [];
  const env = vm.createContext({
    ...hostLang('ko'),
    h: fakeH,
    button: fakeButton,
    localStorage: fakeStorage(),
    window: { addEventListener: (type: string, fn: unknown) => resize.push([type, fn]) },
    document: { getElementById: () => ({ querySelector: (q: string) => (q === '[data-update="marquee"]' ? track : null) }) },
  });
  vm.runInContext(`${UPDATE_LINE}\nthis.pace = paceMarquee;`, env);
  (env as unknown as { pace: () => void }).pace();
  assert.equal(props.get('--update-marquee-duration'), '30.00s', '1200px 를 30초에 지난다(초당 40px)');
  assert.equal(props.get('--update-marquee-delay'), '-20.00s', '줄 너비(800px)만큼 지난 때에서 시작한다');
  const speed = track.offsetWidth / parseFloat(props.get('--update-marquee-duration')!);
  assert.ok(speed >= 35 && speed <= 45, `초당 40px 쯤이다(${speed})`);
  assert.deepEqual(resize, [['resize', (env as unknown as { pace: unknown }).pace]], '창의 너비가 바뀌면 다시 맞춘다');
  // 너비를 재지 못하면 아무것도 바꾸지 않는다(CSS 의 느린 기본값을 쓴다)
  props.clear();
  track.offsetWidth = 0;
  (env as unknown as { pace: () => void }).pace();
  assert.equal(props.size, 0);
});

test('화면: 흐르는 줄의 CSS. 줄 안에서만 흐르고, 마우스와 포커스에서 멈추고, 움직임을 줄이는 설정이어도 흐른다(rawdev 2026-12-16)', () => {
  const html = fs.readFileSync(new URL('index.html', DIR), 'utf8');
  assert.match(html, /@keyframes update-marquee \{ to \{ transform: translateX\(-100%\); \} \}/);
  assert.match(html, /#updateLine \.update-toggle \{[^}]*overflow: hidden;[^}]*white-space: nowrap;/, '흐르는 글은 줄의 너비 밖으로 나가지 않는다');
  const track = /#updateLine \.update-marquee-track \{[^}]*animation: update-marquee var\(--update-marquee-duration, (\d+)s\)/.exec(html);
  assert.ok(track, '흐르는 칸에 애니메이션이 있다');
  assert.ok(Number(track[1]) >= 45, `재지 못했을 때의 기본값도 느리다(${track[1]}초)`);
  assert.match(html, /#updateLine:hover \.update-marquee-track, #updateLine:focus-within \.update-marquee-track \{ animation-play-state: paused; \}/);
  assert.ok(!/prefers-reduced-motion[^{]*\{[^{}]*#updateLine/.test(html), '움직임을 줄이는 설정에서 흐름을 끄는 규칙이 없다');
  assert.match(html, /#updateLine \.update-links \{[^}]*flex: none;[^}]*margin-left: auto;/, '링크 셋은 줄의 오른쪽 끝에 있다');
  assert.ok(!/<marquee/i.test(html) && !/['"]marquee['"]\s*,\s*\{/.test(UPDATE_LINE), '옛 marquee 요소를 쓰지 않는다');
  // 빠르기는 CSS 사용자 속성으로만 넣는다(style 속성 글을 짓지 않는다)
  assert.ok(!/setAttribute\(\s*['"]style['"]/.test(UPDATE_LINE), 'style 속성을 글로 넣지 않는다');
});

test('화면: 알림 줄의 코드는 innerHTML 을 쓰지 않는다(다른 사람이 쓴 이름이 들어간다)', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(UPDATE_LINE), '알림 줄에 HTML 로 넣는 코드가 없다');
});

test('화면: 플러그인 창 아래의 작은 링크 둘. 사이트의 처음 화면과 커뮤니티를 새 창으로 연다. 주소에 값을 붙이지 않는다', () => {
  const code = slice('/** 사람들이 묻고 답하는 곳(GitHub Discussions). */', '\nfunction renderPlugins() {');
  assert.equal(/const COMMUNITY_URL = '([^']+)';/.exec(code)?.[1], COMMUNITY, '알림 줄의 시험이 쓰는 커뮤니티 주소와 같다');
  for (const language of ['ko', 'en'] as const) {
    const env = vm.createContext({ ...hostLang(language), lang: language, h: fakeH });
    vm.runInContext(`${code}\nthis.view = pluginLinksView;`, env);
    const view = (env as unknown as { view: (r: unknown) => FakeNode }).view;
    const links = all(view('https://aic.aiakiv.net/'), (x) => x.tag === 'a');
    assert.deepEqual(
      links.map((a) => [text(a), a.props.href, a.props.target, a.props.rel]),
      [
        [language === 'ko' ? '플러그인 더 찾기' : 'Find more plugins', 'https://aic.aiakiv.net/', '_blank', 'noopener noreferrer'],
        [language === 'ko' ? '커뮤니티' : 'Community', COMMUNITY, '_blank', 'noopener noreferrer'],
      ],
    );
    for (const a of links) assert.ok(!a.props.href.includes('?'), a.props.href);
    // 사이트 주소가 http(s) 가 아니면 커뮤니티만 둔다
    assert.deepEqual(all(view('file:///etc'), (x) => x.tag === 'a').map((a) => 'data-community' in a.props), [true]);
    assert.deepEqual(all(view(undefined), (x) => x.tag === 'a').map((a) => 'data-community' in a.props), [true]);
  }
});

/** 눈 표시의 "꺼짐" 글(host.js 의 WATCH_TEXT.off). renderWatchState 가 그 title 과 같은 글을 noteWatchOff 로 넣는다. */
const WATCH_OFF = 'AI 에게 알림 꺼짐: 화면에서 보낸 것을 AI 가 바로 알지 못합니다. AI 에게 이 작업을 열어 달라고 하고, 그래도 꺼져 있으면 aic watch 를 켜 달라고 하세요';
/** 흐르는 칸의 맨 앞 경고. 없으면 null 이다. */
const warnOf = (s: ReturnType<typeof load>) => {
  const track = s.find('marquee');
  const first = track?.children[0];
  return first && typeof first !== 'string' && first.props['data-update'] === 'watch-off' ? { cls: first.props.class, text: text(first) } : null;
};

test('화면: aic watch 가 꺼지면 흐르는 줄의 맨 앞에 눈 표시와 같은 글이 경고 색으로 흐른다. 소식이 함께 있으면 그 뒤에 잇고, 켜지면 곧바로 내린다(rawdev 2026-12-17)', async () => {
  const s = load();
  s.state.answer = answer([item('rawdev.novel', 'Novel')], {}, [postOf(12, 'news', 'Hello')]);
  await s.refresh();
  assert.equal(warnOf(s), null, '켜져 있으면 경고가 없다');
  s.watchOff(WATCH_OFF);
  assert.deepEqual(warnOf(s), { cls: 'update-watch-off', text: WATCH_OFF }, '경고가 맨 앞이고 경고 색의 칸이다');
  assert.equal(s.lineText(), `${WATCH_OFF}. 등록 사이트의 새 플러그인: Novel. 등록 사이트 소식: Hello`);
  assert.equal(s.find('toggle').props.class, 'update-toggle update-marquee', '흐르는 줄 그대로다');
  // 소식을 다시 읽어도 경고는 그대로 맨 앞이다
  await s.refresh();
  assert.equal(warnOf(s)?.text, WATCH_OFF);
  // [닫기] 는 소식만 닫는다. 경고는 aic watch 가 켜질 때까지 남는다
  s.click('close');
  assert.equal(s.line.hidden, false);
  assert.equal(s.find('toggle'), undefined, '닫은 소식은 흐르지 않는다');
  assert.equal(warnOf(s)?.text, WATCH_OFF);
  assert.deepEqual(s.links().map((x) => x[0]), ['plugins', 'community', 'news'], '링크는 그대로 오른쪽 끝에 있다');
  // 켜지면 곧바로 내린다
  s.watchOff(null);
  assert.equal(warnOf(s), null);
  assert.equal(s.find('watch'), undefined);
  assert.equal(s.line.hidden, false, '링크는 남는다');
  // 같은 글을 다시 넣어도 한 번만 그린다
  s.watchOff(WATCH_OFF);
  const before = s.line.children;
  s.watchOff(WATCH_OFF);
  assert.equal(s.line.children, before);
});

test('화면: 보일 소식도 링크도 없어 숨은 줄도 aic watch 꺼짐 경고만으로 나온다. 누르면 상태 줄에 다 보이고, 켜지면 다시 숨는다', async () => {
  const s = load();
  s.state.answer = { ok: true, off: true, checkedAt: null, package: null, plugins: [], site: null };
  await s.refresh();
  assert.equal(s.line.hidden, true);
  s.watchOff(WATCH_OFF);
  assert.equal(s.line.hidden, false, '경고만으로 줄이 나온다');
  const only = s.find('watch');
  assert.ok(only, '경고만 흐르는 버튼');
  assert.deepEqual([only.props.class, only.props.title], ['update-toggle update-marquee', WATCH_OFF]);
  assert.deepEqual(warnOf(s), { cls: 'update-watch-off', text: WATCH_OFF });
  assert.equal(s.find('close'), undefined, '닫을 소식이 없으면 [닫기] 도 없다');
  assert.deepEqual(s.links(), []);
  s.click('watch');
  assert.deepEqual(s.state.status, [[WATCH_OFF, false, true]], '눈 표시를 누를 때처럼 상태 줄에 줄이지 않고 다 보인다');
  s.watchOff(null);
  assert.equal(s.line.hidden, true, '켜지면 다시 숨는다');
  // 코어의 답을 아직 받지 못했을 때도 같다
  const fresh = load('en');
  fresh.watchOff('aic watch is off');
  assert.equal(fresh.line.hidden, false);
  assert.equal(warnOf(fresh)?.text, 'aic watch is off');
});
