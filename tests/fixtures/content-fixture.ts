// 내용 읽기(read_content)를 내는 시험용 개념 패키지(rawdev 2026-11-25 "read_content 개념이야"). 파일 쪽지 패키지(file-fixture)에 readContent 와
// describe().views(쪽지 하나만 읽는 note)를 더한다. 쪽지마다 파트를 내고 차례는 쪽지 id 차례다. 쪽지의 글이 무엇을 낼지 정한다.
// - "file-3": 그 파일의 file 파트(label 은 쪽지 id). 쪽지가 그 파일을 가리킨다
// - "name:file-3": 그 파일을 가리키지 않으면서 file 파트로 부른다(코어가 그 파트를 거절해야 한다)
// - "svg": 왼쪽 절반이 파란 20×10 SVG 파트(label 이 있다)
// - "svgfile:file-3": 그 파일을 asset:a<차례> 로 그리는 SVG 파트. assets 에 { key, file } 로 밝힌다
// - "badsvg": 바깥 주소를 가리키는 SVG(코어가 그리지 않는다)
// - "many:45:text", "many:9:svg": 작은 글이나 그림 파트 여러 개
// - "big:200001": 그만큼의 글자 하나짜리 글 파트
// - "bad:<종류>": 모양이 틀린 답(type, missing, extra, notlist, fileid, label, notobject)
// - 그 밖: 글 파트 "쪽지 <id>: <글>"
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fileFixture } from './file-fixture.ts';

const EXTRA = `
(function () {
  var FILE = /^file-[1-9][0-9]*$/;
  var NAMED = /^name:(file-[1-9][0-9]*)$/;
  var SVGFILE = /^svgfile:(file-[1-9][0-9]*)$/;
  var SMALL = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" fill="#00ff00"/></svg>';
  var plain = globalThis.__aicPlugin.describe;
  globalThis.__aicPlugin.describe = function () {
    var d = plain.apply(this, arguments);
    d.id = 'aic.fixture-content';
    d.views = [{ summary: '쪽지 하나만 읽는다', input: { note: '쪽지의 record id' }, example: { note: 'k1' } }];
    return d;
  };
  function byId(a, b) {
    var na = Number(a.id.replace(/\\D/g, ''));
    var nb = Number(b.id.replace(/\\D/g, ''));
    return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function partsOf(n, assets) {
    var t = n.content.text;
    if (FILE.test(t)) return [{ type: 'file', file: t, label: '쪽지 ' + n.id }];
    var named = NAMED.exec(t);
    if (named) return [{ type: 'file', file: named[1] }];
    if (t === 'svg') return [{ type: 'svg', label: '파란 쪽지 ' + n.id, svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10" viewBox="0 0 20 10"><rect x="0" y="0" width="10" height="10" fill="#0000ff"/></svg>' }];
    var sf = SVGFILE.exec(t);
    if (sf) {
      var key = 'a' + (assets.length + 1);
      assets.push({ key: key, file: sf[1] });
      return [{ type: 'svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><image href="asset:' + key + '" x="0" y="0" width="40" height="40" preserveAspectRatio="none"/></svg>' }];
    }
    if (t === 'badsvg') return [{ type: 'svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="https://example.invalid/x.png" width="10" height="10"/></svg>' }];
    var many = /^many:([0-9]+):(text|svg)$/.exec(t);
    if (many) {
      var out = [];
      for (var i = 0; i < Number(many[1]); i++) out.push(many[2] === 'text' ? { type: 'text', text: 't' + i } : { type: 'svg', svg: SMALL });
      return out;
    }
    var big = /^big:([0-9]+)$/.exec(t);
    if (big) return [{ type: 'text', text: new Array(Number(big[1]) + 1).join('가') }];
    return [{ type: 'text', text: '쪽지 ' + n.id + ': ' + t }];
  }
  var BAD = {
    type: { parts: [{ type: 'pdf', text: 'x' }] },
    missing: { parts: [{ type: 'text' }] },
    extra: { parts: [{ type: 'text', text: 'x', lable: 'y' }] },
    notlist: { parts: 'x' },
    fileid: { parts: [{ type: 'file', file: 'f3' }] },
    label: { parts: [{ type: 'svg', svg: '<svg/>', label: 3 }] },
    notobject: 'x',
    top: { parts: [], extra: true }
  };
  globalThis.__aicPlugin.readContent = function (s, req) {
    var notes = Object.values(s.records).filter(function (r) { return r.type === 'note'; }).sort(byId);
    for (var b = 0; b < notes.length; b++) {
      var m = /^bad:(.+)$/.exec(notes[b].content.text);
      if (m) return BAD[m[1]];
    }
    if (req && req.view) {
      var one = notes.filter(function (n) { return n.id === req.view.note; });
      if (typeof req.view.note !== 'string') return { error: 'INVALID_INPUT', summary: 'note 는 쪽지의 record id 글이어야 한다' };
      if (one.length === 0) return { error: 'TARGET_NOT_FOUND', summary: '쪽지 ' + req.view.note + ' 가 없다' };
      notes = one;
    }
    var assets = [];
    var parts = [];
    notes.forEach(function (n) { parts.push.apply(parts, partsOf(n, assets)); });
    return assets.length ? { parts: parts, assets: assets } : { parts: parts };
  };
})();
`;

/** id 는 aic.fixture-content 이고, 조작과 읽기와 출력은 파일 쪽지 패키지와 같다. */
export const contentFixture: LoadedPlugin = makePlugin({ ...fileFixture.manifest, id: 'aic.fixture-content', title: '내용 쪽지' }, `${fileFixture.code}\n${EXTRA}`, fileFixture.dir);
