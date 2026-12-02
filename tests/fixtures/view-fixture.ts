// 보기 조건(view)을 받는 시험용 개념 패키지(032 30절 13번). 쪽지 그림 패키지(svg-fixture)에 describe().views 와 view 를 읽는
// renderOutput 을 더한다. 받는 보기는 둘이다. note 는 쪽지 하나의 칸(20×20)만 그리고, from 과 count 는 그 차례부터 몇 칸을 그린다.
// 없는 쪽지나 범위 밖의 차례는 플러그인이 거절한다. 출력의 이름은 note 보기면 notes-<쪽지 id>.svg, 그 밖에는 notes.svg 다.
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { svgFixture } from './svg-fixture.ts';

const EXTRA = `
(function () {
  var plain = globalThis.__aicPlugin.describe;
  globalThis.__aicPlugin.describe = function () {
    var d = plain.apply(this, arguments);
    d.id = 'aic.fixture-view';
    d.views = [
      { summary: '쪽지 하나만 본다', input: { note: '쪽지의 record id' }, example: { note: 'k1' } },
      { summary: '차례로 몇 칸을 본다', input: { from: '첫 칸의 차례(0 부터)', count: '칸 수(1 이상)' }, example: { from: 0, count: 2 } }
    ];
    return d;
  };
  var whole = globalThis.__aicPlugin.renderOutput;
  globalThis.__aicPlugin.renderOutput = function (s, req) {
    var view = req && req.view;
    if (!view) return whole(s, req);
    if ((req && req.format) !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY', summary: '쪽지 그림의 출력은 svg 하나다' };
    var notes = Object.values(s.records).filter(function (r) { return r.type === 'note'; }).sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
    var from = 0;
    var count = notes.length;
    if (view.note !== undefined) {
      if (typeof view.note !== 'string') return { error: 'INVALID_INPUT', summary: 'note 는 쪽지의 record id 글이어야 한다' };
      from = notes.findIndex(function (n) { return n.id === view.note; });
      if (from < 0) return { error: 'TARGET_NOT_FOUND', summary: '쪽지 ' + view.note + ' 가 없다' };
      count = 1;
    } else {
      if (typeof view.from !== 'number' || typeof view.count !== 'number' || view.count < 1) return { error: 'INVALID_INPUT', summary: 'from 과 count 는 숫자이고 count 는 1 이상이어야 한다' };
      if (view.from < 0 || view.from + view.count > notes.length) return { error: 'TARGET_NOT_FOUND', summary: '쪽지는 ' + notes.length + '칸이다. ' + view.from + ' 부터 ' + view.count + '칸은 범위 밖이다' };
      from = view.from;
      count = view.count;
    }
    var body = notes.slice(from, from + count).map(function (n, i) { return '<rect x="' + ((from + i) * 20 + 5) + '" y="5" width="10" height="10" fill="#d00"/>'; }).join('');
    // 쪽지 하나의 보기는 그 쪽지를 알아볼 이름을 준다. 차례의 보기는 전체와 같은 이름이다(코어가 이름을 바꾸지 않는지 본다)
    var fileName = view.note !== undefined ? 'notes-' + view.note + '.svg' : 'notes.svg';
    return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: fileName, content: '<svg xmlns="http://www.w3.org/2000/svg" width="' + (count * 20) + '" height="20" viewBox="' + (from * 20) + ' 0 ' + (count * 20) + ' 20">' + body + '</svg>' };
  };
})();
`;

/** id 는 aic.fixture-view 이고, 보기 조건이 없을 때의 그림은 쪽지 그림 패키지와 같다. */
export const viewFixture: LoadedPlugin = makePlugin({ ...svgFixture.manifest, id: 'aic.fixture-view', title: '쪽지 보기' }, `${svgFixture.code}\n${EXTRA}`, svgFixture.dir);
