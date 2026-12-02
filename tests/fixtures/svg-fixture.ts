// SVG 를 내는 시험용 개념 패키지(032 30절 10번에서 12번). 쪽지 패키지(plugin-fixture)에 renderOutput 과 describeSelection 을
// 더한다. 그림은 쪽지마다 20×20 칸 하나이고 칸 가운데에 빨간 네모(10×10)를 그린다. 네모 밖은 칠하지 않아 투명하다. 쪽지가 늘면
// 그림이 옆으로 넓어지므로 revision 마다 크기가 다르다. 실제 SVG 그림 플러그인(packages/plugin-svg)은 다른 세션이 고치고 있어
// 시험이 그 변화에 흔들리지 않게 따로 둔다.
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fixture } from './fixture-plugin.ts';

const EXTRA = `
globalThis.__aicPlugin.renderOutput = function (s, req) {
  if ((req && req.format) !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY', summary: '쪽지 그림의 출력은 svg 하나다' };
  var notes = Object.values(s.records).filter(function (r) { return r.type === 'note'; }).sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  if (notes.length === 0) return { error: 'INVALID_STATE', summary: '쪽지가 없다' };
  var w = notes.length * 20;
  var body = notes.map(function (n, i) { return '<rect x="' + (i * 20 + 5) + '" y="5" width="10" height="10" fill="#d00"/>'; }).join('');
  return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: 'notes.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="20" viewBox="0 0 ' + w + ' 20">' + body + '</svg>' };
};
globalThis.__aicPlugin.describeSelection = function (s, input) {
  var sel = input.selection || {};
  var note = s.records[sel.note];
  if (!note) return { text: '가리킨 쪽지 ' + sel.note + ' 는 지워졌다', targets: [], gone: [String(sel.note)] };
  return { text: '가리킨 쪽지: (' + note.id + ') 지금 글 "' + note.content.text + '"', targets: [note.id], gone: [] };
};
`;

/** id 는 aic.fixture-svg 이고 나머지(조작, 읽기)는 쪽지 패키지와 같다. */
export const svgFixture: LoadedPlugin = makePlugin({ ...fixture.manifest, id: 'aic.fixture-svg', title: '쪽지 그림' }, `${fixture.code}\n${EXTRA}`, fixture.dir);
