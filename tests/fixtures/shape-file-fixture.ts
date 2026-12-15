// 플러그인이 plan 의 답으로 작업 파일을 만드는 시험용 개념 패키지(draft_3d_shape_files.md 4.2절, rawdev 2026-12-16 10절의 추천을 모두 받음). 쪽지
// 패키지(plugin-fixture)에 다음을 더한다.
// - shape.put: input.after 를 쪽지의 내용으로, input.files 를 PlanOk.files 로 그대로 낸다. input.note 가 있으면 그 쪽지를 고친다. 글 값의 @ 는 $ 로
//   바꾼다(입력에 임시 이름 모양의 글이 그대로 있으면 코어가 사람이 쓴 글로 보므로, 플러그인이 지은 이름처럼 만든다). input.seen 이면 plan 이 받은 파일의
//   사실을 다른 쪽지의 글로 적는다.
// - shape.big: 글자 chars 개짜리 JSON 글 파일을 count 개 만들어 쪽지 하나가 모두 가리킨다(한도와 그리는 글의 합계를 본다).
// - validate: 셋째 인자(newFiles)를 받는다. 바뀐 쪽지의 내용에 probe 가 있으면 받은 것을 거절의 글로 알린다. 새 파일의 JSON 에 bad 가 참이면 거절한다.
// - project: 읽기의 json 에 쪽지의 shape 와 받은 파일의 사실(files)을 싣는다.
// - renderOutput: svg 는 받은 파일마다 글 전체가 왔는지를 <desc> 에 적고, 크기를 그 수로 정한다(너비 10 + 글이 온 파일 수 × 10, 높이 10 + 빠진 파일 수
//   × 10. read_image 의 답이 SVG 의 크기를 적는다). html 은 쪽지의 shape 마다 { key, file, as: "json" } 와 데이터 칸의 "asset:sN" 을 낸다. 쪽지에
//   outside 가 있으면 칸 밖의 스크립트에도 asset:s1 을 둔다. 쪽지에 svgJson 이 있으면 svg 에도 as: "json" 을 낸다(거절되어야 한다).
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fixture } from './fixture-plugin.ts';

const EXTRA = `
var FILE_ID = /^file-[1-9][0-9]*$/;
function dollar(v) {
  if (typeof v === 'string') return v.charAt(0) === '@' ? '$' + v.slice(1) : v;
  if (Array.isArray(v)) return v.map(dollar);
  if (v && typeof v === 'object') {
    var o = {};
    Object.keys(v).forEach(function (k) { o[k] = dollar(v[k]); });
    return o;
  }
  return v;
}
function shapeNotes(s) {
  return Object.values(s.records).filter(function (r) { return r.type === 'note' && typeof r.content.shape === 'string' && FILE_ID.test(r.content.shape); }).sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
}
function seenOf(s) {
  var files = s.files || {};
  return Object.keys(files).sort().map(function (k) {
    var f = files[k];
    return k + ':' + (typeof f.text === 'string' ? 'text' + f.text.length : f.textOmitted ? 'omitted' : 'none') + (f.plugin ? ':' + f.plugin : '');
  }).join(',');
}
var basePlan = globalThis.__aicPlugin.plan;
globalThis.__aicPlugin.plan = function (s, op, ctx) {
  var input = op.input || {};
  if (op.op === 'shape.put') {
    var id = input.note || op.as || '$~' + ctx.stepIndex + '.0';
    var change = { id: id, type: 'note', after: dollar(input.after) };
    if (!input.note) change.prefix = 'k';
    var out = { changes: [change], summary: 'shape ' + id };
    if (input.files !== undefined) out.files = dollar(input.files);
    if (input.seen) out.changes.push({ id: '$~' + ctx.stepIndex + '.1', type: 'note', prefix: 'k', after: { text: 'seen ' + seenOf(s) } });
    return out;
  }
  if (op.op === 'shape.big') {
    var files = [];
    var names = [];
    for (var i = 0; i < input.count; i += 1) {
      var name = '$big' + i;
      names.push(name);
      files.push({ name: name, text: '"' + String.fromCharCode(97 + i).repeat(input.chars) + '"', fileName: 'big' + i });
    }
    return { changes: [{ id: op.as || '$~' + ctx.stepIndex + '.0', type: 'note', prefix: 'k', after: { text: 'big', shapes: names } }], files: files, summary: 'big files' };
  }
  return basePlan(s, op, ctx);
};
var baseValidate = globalThis.__aicPlugin.validate;
globalThis.__aicPlugin.validate = function (cand, changed, newFiles) {
  var out = baseValidate(cand, changed);
  changed.forEach(function (id) {
    var r = cand.records[id];
    if (r && r.type === 'note' && r.content.probe) {
      var seen = newFiles === undefined ? 'no newFiles' : Object.keys(newFiles).sort().map(function (k) { return k + ':' + newFiles[k].length; }).join(',');
      out.push({ level: 'error', code: 'probe', record: id, message: 'validate saw ' + seen });
    }
  });
  if (newFiles) {
    Object.keys(newFiles).forEach(function (k) {
      var v = JSON.parse(newFiles[k]);
      if (v && v.bad) out.push({ level: 'error', code: 'bad_shape', record: changed[0], message: 'bad shape in ' + k });
    });
  }
  return out;
};
var baseProject = globalThis.__aicPlugin.project;
globalThis.__aicPlugin.project = function (s, scope, mine) {
  var r = baseProject(s, scope, mine);
  if (r && r.json) {
    r.json.shapes = Object.values(s.records).filter(function (n) { return n.type === 'note'; }).map(function (n) { return { id: n.id, text: n.content.text, shape: n.content.shape === undefined ? null : n.content.shape }; });
    r.json.files = s.files || null;
  }
  return r;
};
globalThis.__aicPlugin.renderOutput = function (s, req) {
  var notes = shapeNotes(s);
  var seen = seenOf(s);
  var assets = notes.map(function (n, i) { return { key: 's' + (i + 1), file: n.content.shape, as: 'json' }; });
  if (req.format === 'svg') {
    var files = s.files || {};
    var full = Object.keys(files).filter(function (k) { return typeof files[k].text === 'string' && files[k].plugin; }).length;
    var omitted = Object.keys(files).filter(function (k) { return files[k].textOmitted; }).length;
    var w = 10 + full * 10;
    var h = 10 + omitted * 10;
    var svgAssets = notes.some(function (n) { return n.content.svgJson; }) ? assets : [];
    return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: 'shapes.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><desc>' + seen + '</desc><rect width="' + w + '" height="' + h + '" fill="#48c"/></svg>', assets: svgAssets };
  }
  if (req.format === 'html') {
    var data = { shapes: notes.map(function (n, i) { return 'asset:s' + (i + 1); }), seen: seen };
    var json = JSON.stringify(data).replace(/[<>&\\u2028\\u2029]/g, function (c) { return '\\\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
    var outside = notes.some(function (n) { return n.content.outside; }) ? '<script>var x = "asset:s1";</script>' : '';
    return { ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'shapes.html', content: '<!doctype html><title>shapes</title><body>' + outside + '<script type="application/json" data-aic-data>' + json + '</script><p>end</p></body>', assets: assets };
  }
  return { error: 'UNSUPPORTED_CAPABILITY', summary: 'html 과 svg 만 낸다' };
};
`;

/** id 는 aic.fixture-shapes 이고 조작과 읽기는 쪽지 패키지에 위의 것을 더한 것이다. */
export const shapeFixture: LoadedPlugin = makePlugin({ ...fixture.manifest, id: 'aic.fixture-shapes', title: '모양 쪽지' }, `${fixture.code}\n${EXTRA}`, fixture.dir);
