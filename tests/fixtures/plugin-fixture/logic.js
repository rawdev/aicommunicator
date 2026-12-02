// 시험용 개념 패키지(032 13.3절 인스턴스, 033 6절 버전). 두 번째 개념 플러그인을 기다리지 않고 인스턴스마다의 플러그인,
// 옮기기, 버전 올리기를 본다. 쪽지(note) record 를 더하고 고치고 지운다.
// 0.2.0 부터는 쪽지에 핀(pin) record 를 붙인다. 0.1.0 은 핀을 알지 못해 읽기에서 빠진다(033 4.3절 제한된 읽기).
// note.import 는 요청에 건네진 결과물(CallContext.artifact)의 구간을 받은 그대로 쪽지로 옮긴다(033 4.1절, 6절). 받은 구간과
// 순서를 쪽지의 source 에 남겨 시험이 플러그인이 받은 것을 볼 수 있게 한다. 옮길 것이 없으면 plan 에서 거절한다.
// 같은 소스를 앞에 __aicFixtureLevel 한 줄을 붙여 버전만 다른 빌드로 만든다(tests/fixtures/fixture-plugin.ts).
var LEVEL = globalThis.__aicFixtureLevel || 1;
var VERSION = '0.' + LEVEL + '.0';

function byId(a, b) {
  var na = Number(a.id.replace(/\D/g, ''));
  var nb = Number(b.id.replace(/\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function all(s, type) {
  return Object.values(s.records).filter(function (r) { return r.type === type; }).sort(byId);
}

function fail(code, summary) {
  return { error: code, summary: summary };
}

function needNote(s, id) {
  var r = typeof id === 'string' ? s.records[id] : undefined;
  return r && r.type === 'note' ? r : null;
}

globalThis.__aicPlugin = {
  describe: function () {
    var ops = [
      { op: 'note.add', input: { text: '글' }, summary: '쪽지를 더한다' },
      { op: 'note.update', input: { note: '쪽지 id', text: '글' }, summary: '쪽지를 고친다' },
      { op: 'note.remove', input: { note: '쪽지 id' }, summary: '쪽지를 지운다' },
      { op: 'note.import', input: { skip: '건너뛸 구간 키의 목록(선택)' }, summary: '요청에 건넨 결과물의 구간을 쪽지로 옮긴다', usesArtifact: true },
    ];
    if (LEVEL >= 2) ops.push({ op: 'note.pin', input: { note: '쪽지 id' }, summary: '쪽지에 핀을 붙인다' });
    return { id: 'aic.fixture', version: VERSION, title: '쪽지', operations: ops, markGuide: '', aiGuide: '시험용 쪽지 화면이다. 쪽지는 note.add 로 더한다.' };
  },

  initialize: function () {
    return [{ id: '$첫', type: 'note', prefix: 'k', after: { text: '처음 쪽지' } }];
  },

  plan: function (s, op, ctx) {
    var input = op.input || {};
    if (op.op === 'note.add') {
      if (typeof input.text !== 'string' || input.text === '') return fail('INVALID_INPUT', '쪽지의 글이 비어 있다');
      return { changes: [{ id: op.as || '$~' + ctx.stepIndex + '.0', type: 'note', prefix: 'k', after: { text: input.text } }], summary: '쪽지 더함: ' + input.text };
    }
    if (op.op === 'note.update') {
      var u = needNote(s, input.note);
      if (!u) return fail('TARGET_NOT_FOUND', '쪽지 ' + input.note + ' 을 찾을 수 없다');
      return { changes: [{ id: u.id, type: 'note', after: { text: input.text } }], summary: u.id + ' 고침: ' + input.text };
    }
    if (op.op === 'note.remove') {
      var d = needNote(s, input.note);
      if (!d) return fail('TARGET_NOT_FOUND', '쪽지 ' + input.note + ' 을 찾을 수 없다');
      return { changes: [{ id: d.id, type: 'note', after: null }], summary: d.id + ' 지움' };
    }
    if (op.op === 'note.import') {
      var a = ctx.artifact;
      if (!a || !Array.isArray(a.sections)) return fail('INVALID_INPUT', '건넨 결과물이 없다. apply_operation 에 artifact 를 붙인다');
      var skip = Array.isArray(input.skip) ? input.skip : [];
      var take = a.sections.filter(function (x) { return skip.indexOf(x.key) < 0; });
      if (take.length === 0) return fail('INVALID_INPUT', '결과물 ' + a.id + ' 에서 쪽지로 옮길 구간이 없다');
      return {
        changes: take.map(function (x, i) {
          return {
            id: '$~' + ctx.stepIndex + '.' + i,
            type: 'note',
            prefix: 'k',
            after: { text: x.text, source: { artifact: a.id, key: x.key, label: x.label, unconfirmed: a.unconfirmed } },
          };
        }),
        summary: '결과물 ' + a.id + ' 의 ' + take.map(function (x) { return x.key; }).join(', ') + ' 을 쪽지로 옮김',
      };
    }
    if (op.op === 'note.pin' && LEVEL >= 2) {
      var p = needNote(s, input.note);
      if (!p) return fail('TARGET_NOT_FOUND', '쪽지 ' + input.note + ' 을 찾을 수 없다');
      return { changes: [{ id: op.as || '$~' + ctx.stepIndex + '.0', type: 'pin', prefix: 'pin', after: { note: p.id } }], summary: p.id + ' 에 핀' };
    }
    return fail('INVALID_INPUT', '모르는 조작 ' + op.op);
  },

  validate: function (cand, changed) {
    var out = [];
    changed.forEach(function (id) {
      var r = cand.records[id];
      if (!r) return;
      if (r.type === 'note' && (typeof r.content.text !== 'string' || r.content.text === '')) out.push({ level: 'error', code: 'empty_note', record: id, message: id + ' 의 글이 비어 있다' });
      if (r.type === 'pin' && !(cand.records[r.content.note] && cand.records[r.content.note].type === 'note')) {
        out.push({ level: 'error', code: 'dangling_pin', record: id, message: id + ' 이 가리키는 쪽지가 없다' });
      }
    });
    return out;
  },

  project: function (s, scope) {
    var notes = all(s, 'note');
    if (scope && scope.target) {
      notes = notes.filter(function (n) { return n.id === scope.target; });
      if (notes.length === 0) return fail('TARGET_NOT_FOUND', scope.target + ' 이 없다');
    }
    var pins = LEVEL >= 2 ? all(s, 'pin') : [];
    var lines = notes.map(function (n) { return '- (' + n.id + ') ' + n.content.text; });
    pins.forEach(function (p) { lines.push('- 핀 ' + p.id + ': ' + p.content.note); });
    return {
      text: '쪽지\n' + (lines.length ? lines.join('\n') : '(비어 있음)'),
      json: { notes: notes.map(function (n) { return { id: n.id, text: n.content.text }; }), pins: pins.map(function (p) { return { id: p.id, note: p.content.note }; }) },
      scopeLabel: scope && scope.target ? '쪽지 ' + scope.target : '전체',
      records: notes.map(function (n) { return n.id; }),
    };
  },

  extractRefs: function (r) {
    if (r.type === 'pin') return [{ from: r.id, to: r.content.note, kind: 'pin_note' }];
    return [];
  },

  resolveTarget: function (s, t) {
    var r = s.records[t.id];
    if (!r || r.type !== 'note') return { found: false };
    return { found: true, label: r.content.text };
  },

  prepareGeneration: function (s, scope, medium) {
    if (medium !== 'text') return fail('UNSUPPORTED_CAPABILITY', '글만 만든다');
    var notes = all(s, 'note');
    if (scope.targets) notes = notes.filter(function (n) { return scope.targets.indexOf(n.id) >= 0; });
    return {
      material: '쪽지\n' + notes.map(function (n) { return '- ' + n.content.text; }).join('\n'),
      sections: notes.map(function (n) { return { key: n.id, label: n.content.text, content: n.content.text }; }),
      records: notes.map(function (n) { return n.id; }),
    };
  },

  interpretSelection: function () {
    return { candidates: [] };
  },
};
