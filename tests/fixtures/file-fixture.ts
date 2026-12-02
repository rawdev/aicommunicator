// 작업 파일을 쓰는 시험용 개념 패키지(rawdev 2026-11-25, 코어가 작업 파일을 맡는다). 쪽지 패키지(plugin-fixture)에 renderOutput 과
// describeSelection 을 더하고, 읽기(project)가 코어가 건넨 파일의 사실(state.files)을 글 끝에 적게 한다. 글이 파일 id(file-3)와 똑같은
// 쪽지가 그 파일을 가리킨다. 출력은 쪽지마다 html 은 <img src="asset:kN">, svg 는 <image href="asset:kN">이고, assets 에 { key, file } 로
// 그 파일을 밝힌다. 출력 끝에 플러그인이 받은 파일 수(files=N)를 적어 시험이 renderOutput 에도 사실이 왔는지 본다. 글이 "name:file-3" 인 쪽지는
// 그 파일을 가리키지 않으면서 출력에서 이름으로 부른다(코어가 거절해야 한다). note.sized 조작은 plan 이 받은 파일의 사실을 쪽지로 적는다.
// 글이 crash 인 쪽지가 있으면 SVG 에 resvg 가 멈추는 묶음을 더한다.
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fixture } from './fixture-plugin.ts';

const EXTRA = `
var FILE_ID = /^file-[1-9][0-9]*$/;
// "name:file-3" 쪽지는 파일 id 를 글 값 그대로 갖지 않으면서 출력에서 그 파일을 이름으로 부른다(가리키지 않은 파일을 쓰려는 플러그인 흉내)
var NAMED = /^name:(file-[1-9][0-9]*)$/;
function fileOf(n) {
  return FILE_ID.test(n.content.text) ? n.content.text : NAMED.exec(n.content.text)[1];
}
function fileNotes(s) {
  return Object.values(s.records).filter(function (r) { return r.type === 'note' && (FILE_ID.test(r.content.text) || NAMED.test(r.content.text)); }).sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
}
var baseProject = globalThis.__aicPlugin.project;
globalThis.__aicPlugin.project = function (s, scope, mine) {
  var r = baseProject(s, scope, mine);
  if (r && typeof r.text === 'string' && s.files) r.text += '\\nFILES ' + JSON.stringify(s.files);
  return r;
};
globalThis.__aicPlugin.renderOutput = function (s, req) {
  var format = req && req.format;
  if (format !== 'html' && format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY', summary: 'html 과 svg 만 낸다' };
  var notes = fileNotes(s);
  var count = s.files ? Object.keys(s.files).length : 0;
  var assets = notes.map(function (n, i) { return { key: 'k' + (i + 1), file: fileOf(n) }; });
  if (format === 'html') {
    var body = notes.map(function (n, i) { return '<img src="asset:k' + (i + 1) + '" alt="' + n.id + '">'; }).join('');
    return { ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'page.html', content: '<!doctype html><title>files=' + count + '</title><body>' + body + '</body>', assets: assets };
  }
  var w = Math.max(1, notes.length) * 40;
  var imgs = notes.map(function (n, i) { return '<image href="asset:k' + (i + 1) + '" x="' + (i * 40) + '" y="0" width="40" height="40" preserveAspectRatio="none"/>'; }).join('');
  // 글이 crash 인 쪽지가 있으면 resvg 가 멈추는 묶음(그림 밖으로 통째로 나간 묶음의 opacity)을 더한다. 그리다 실패한 뒤를 시험한다
  if (Object.values(s.records).some(function (r) { return r.type === 'note' && r.content.text === 'crash'; })) imgs += '<g transform="translate(2000 2000)" opacity="0.9"><rect width="40" height="40" fill="#48c"/></g>';
  return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: 'files.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="40" viewBox="0 0 ' + w + ' 40"><desc>files=' + count + '</desc>' + imgs + '</svg>', assets: assets };
};
globalThis.__aicPlugin.describeSelection = function (s, input) {
  var sel = input.selection || {};
  return { text: '가리킨 쪽지 ' + sel.note + ', 파일 ' + (s.files ? Object.keys(s.files).join(',') : '없음'), targets: [], gone: [] };
};
// note.sized 는 plan 이 받은 파일의 사실(state.files)을 쪽지 글로 옮긴다(rawdev 2026-11-29, plan 이 파일의 사실을 받는다). 글은
// "sized <파일> <그 파일의 사실 JSON> seen=<받은 파일 id 들>" 이고, 받은 칸이 없으면 "sized <파일> nofiles" 다. 글이 더 길어 파일을 가리키지 않는다
var basePlan = globalThis.__aicPlugin.plan;
globalThis.__aicPlugin.plan = function (s, op, ctx) {
  if (op.op !== 'note.sized') return basePlan(s, op, ctx);
  var file = op.input && op.input.file;
  var text = s.files ? 'sized ' + file + ' ' + JSON.stringify(s.files[file] || null) + ' seen=' + Object.keys(s.files).join(',') : 'sized ' + file + ' nofiles';
  return { changes: [{ id: op.as || '$~' + ctx.stepIndex + '.0', type: 'note', prefix: 'k', after: { text: text } }], summary: '파일 크기 쪽지: ' + file };
};
`;

/** id 는 aic.fixture-files 이고 조작과 읽기는 쪽지 패키지와 같다. */
export const fileFixture: LoadedPlugin = makePlugin({ ...fixture.manifest, id: 'aic.fixture-files', title: '파일 쪽지' }, `${fixture.code}\n${EXTRA}`, fixture.dir);
