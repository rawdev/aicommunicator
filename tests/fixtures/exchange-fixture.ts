// 데이터 넘기기(draft_plugin_exchange.md)를 시험하는 개념 패키지. 노드(node: name, parent, color, file)와 선(edge: from, to, label)을 갖고, 패키지마다
// 내보내는 모양 하나(tree, graph, list, table, file)를 정한다. 들이기는 다섯 모양을 모두 받고, 받는 칸은 8.1절의 규정으로 밝힌다(name 은 꼭 있어야 하는
// 글, color 는 red, blue, green, gray 가운데 하나, 그래프의 선은 label, 나무 옆의 links, 파일은 png 와 svg). 지시의 options 로 거절(fail), 큰 결과(big,
// 실행기의 돌려주는 값 한도를 넘는다), 끝나지 않음(spin), 이름 없는 노드(blank, validate 의 오류), 플러그인의 dropped 한 줄(note)을 흉내 낸다. 노드
// 이름이 boom 이면 내보내기를 거절하고, broken 이면 뼈대가 틀린 데이터를 낸다. wide 면 그림이 3000 픽셀 너비다. 들인 노드의 content.src 는 그 데이터
// 항목 id 이고, 내보낼 때 src 칸으로 나간다(대상은 src 를 받지 않는다).
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import type { Manifest } from '../../packages/core/src/runner/runner.ts';

const CODE = `
var SHAPE = globalThis.__exShape || 'tree';
function byId(a, b) {
  var na = Number(a.id.replace(/\\D/g, '')), nb = Number(b.id.replace(/\\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function of(s, type) { return Object.values(s.records).filter(function (r) { return r.type === type; }).sort(byId); }
function fail(code, summary) { return { error: code, summary: summary }; }
var NODE_FIELDS = {
  name: { type: 'text', required: true, about: 'Node name' },
  color: { type: 'text', values: ['red', 'blue', 'green', 'gray'], about: 'Node color' },
};
var PLACE = { append: { about: 'At the top level' }, under: { about: 'Under the node given in at', at: 'required' } };
var OPTIONS = {
  fail: { type: 'boolean', about: 'Refuse the import (test)' },
  big: { type: 'boolean', about: 'Return a result over the runner limit (test)' },
  spin: { type: 'boolean', about: 'Never finish (test)' },
  blank: { type: 'boolean', about: 'Make the nodes without names, so validate refuses them (test)' },
  note: { type: 'text', about: 'A line this screen adds to dropped (test)' },
};
function imp(shape, more) {
  return Object.assign({ shape: shape, summary: 'Each item becomes a node', place: PLACE, options: OPTIONS, example: { place: { mode: 'append' } } }, more);
}
var IMPORTS = [
  imp('tree', { fields: NODE_FIELDS, extras: { links: 'Lines between nodes: from, to, label' } }),
  imp('list', { fields: NODE_FIELDS }),
  imp('graph', { fields: NODE_FIELDS, edgeFields: { label: { type: 'text', about: 'Edge label' } } }),
  imp('table', { fields: NODE_FIELDS }),
  imp('file', { files: { mediaTypes: ['image/png', 'image/svg+xml'] } }),
];
// 틀린 규정: 모르는 모양의 exports, fields 가 없는 list, 옛 모양(instructions)의 graph, 두 번째 tree
var DATA = globalThis.__exBadData
  ? { exports: { shape: 'blob', summary: 'x', fields: {} }, imports: [IMPORTS[0], { shape: 'list', summary: 'x', place: PLACE }, { shape: 'graph', summary: 'old', instructions: { map: 'any' } }, IMPORTS[0]] }
  : { exports: { shape: SHAPE, summary: 'Nodes as a ' + SHAPE, fields: { name: 'Node name', color: 'Node color', src: 'Id of the data item this node was imported from' } }, imports: IMPORTS };

globalThis.__aicPlugin = {
  describe: function () {
    return {
      id: 'aic.ex', version: '0.1.0', title: 'Exchange test',
      operations: [
        { op: 'node.add', input: { name: 'name', parent: 'parent node', color: 'color', file: 'file id' }, summary: 'adds a node' },
        { op: 'node.update', input: { node: 'node id', name: 'name' }, summary: 'renames a node' },
        { op: 'edge.add', input: { from: 'node', to: 'node', label: 'label' }, summary: 'adds an edge' },
        { op: 'rows.file', input: { file: 'file id' }, summary: 'exports rows from a work file' },
      ],
      markGuide: '', aiGuide: 'Exchange test screen.', data: DATA,
    };
  },
  initialize: function () { return []; },
  plan: function (s, op, ctx) {
    var i = op.input || {};
    var t = op.as || '$~' + ctx.stepIndex;
    if (op.op === 'node.add') {
      var c = { name: i.name, parent: i.parent || null };
      if (i.color) c.color = i.color;
      if (i.file) c.file = i.file;
      return { changes: [{ id: t, type: 'node', prefix: 'n', after: c }], summary: 'added ' + i.name };
    }
    if (op.op === 'node.update') {
      var r = s.records[i.node];
      if (!r) return fail('TARGET_NOT_FOUND', 'no ' + i.node);
      return { changes: [{ id: r.id, type: 'node', after: Object.assign({}, r.content, { name: i.name }) }], summary: 'renamed ' + r.id };
    }
    if (op.op === 'edge.add') return { changes: [{ id: t, type: 'edge', prefix: 'e', after: { from: i.from, to: i.to, label: i.label || '' } }], summary: 'edge' };
    if (op.op === 'rows.file') return { changes: [{ id: t, type: 'rowsfile', prefix: 'rf', after: { file: i.file } }], summary: 'rows file' };
    return fail('INVALID_INPUT', 'unknown ' + op.op);
  },
  validate: function (cand, changed) {
    var out = [];
    changed.forEach(function (id) {
      var r = cand.records[id];
      if (r && r.type === 'node' && (typeof r.content.name !== 'string' || r.content.name === '')) out.push({ level: 'error', code: 'empty_name', record: id, message: id + ' has no name' });
    });
    return out;
  },
  project: function (s) {
    return { text: of(s, 'node').map(function (n) { return n.id + ' ' + n.content.name; }).join('\\n') || '(empty)', json: {}, scopeLabel: 'all', records: of(s, 'node').map(function (n) { return n.id; }) };
  },
  extractRefs: function () { return []; },
  resolveTarget: function (s, t) { var r = s.records[t.id]; return r && r.type === 'node' ? { found: true, label: r.content.name } : { found: false }; },
  prepareGeneration: function () { return { material: '', sections: [], records: [] }; },
  interpretSelection: function () { return { candidates: [] }; },
  renderOutput: function (s, req) {
    if (req.format !== 'svg') return fail('UNSUPPORTED_CAPABILITY', 'svg only');
    var ns = of(s, 'node');
    var w = ns.some(function (n) { return n.content.name === 'wide'; }) ? 3000 : 40 * Math.max(1, ns.length);
    var body = ns.map(function (n, i) { return '<rect x="' + (i * 40) + '" y="' + (i % 3) * 20 + '" width="30" height="' + (30 + i) + '" fill="#' + ((i * 1234567 + 99) % 16777215).toString(16).padStart(6, '0') + '"/>'; }).join('');
    return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: 'ex.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="100" viewBox="0 0 ' + w + ' 100">' + body + '</svg>' };
  },
  exportData: function (s, req) {
    var all = of(s, 'node');
    if (all.some(function (n) { return n.content.name === 'boom'; })) return fail('INVALID_STATE', 'the screen has a boom node');
    var pick = null;
    if (req.scope && req.scope.records) pick = req.scope.records;
    if (req.scope && req.scope.selection) pick = (req.scope.selection.payload && req.scope.selection.payload.nodes) || req.scope.selection.records;
    var ns = pick ? all.filter(function (n) { return pick.indexOf(n.id) >= 0; }) : all;
    var item = function (n) { var o = { id: n.id, name: n.content.name }; if (n.content.color) o.color = n.content.color; if (n.content.src) o.src = n.content.src; return o; };
    var fields = { name: 'Node name', color: 'Node color', src: 'Id of the data item this node was imported from' };
    if (SHAPE === 'tree') {
      var by = {};
      ns.forEach(function (n) { by[n.id] = Object.assign(item(n), { children: [] }); });
      var roots = [];
      ns.forEach(function (n) { var p = n.content.parent; if (p && by[p]) by[p].children.push(by[n.id]); else roots.push(by[n.id]); });
      var links = of(s, 'edge').filter(function (e) { return by[e.content.from] && by[e.content.to]; }).map(function (e) { return { from: e.content.from, to: e.content.to, label: e.content.label }; });
      if (all.some(function (n) { return n.content.name === 'broken'; })) roots.push({ id: roots[0].id, name: 'twice' });
      return { shape: 'tree', fields: Object.assign(fields, { links: 'Lines between nodes: from, to, label' }), roots: roots, links: links, notIncluded: [{ what: 'playback sequences', count: 0 }] };
    }
    if (SHAPE === 'graph') return { shape: 'graph', fields: fields, nodes: ns.map(item), edges: of(s, 'edge').map(function (e) { return { id: e.id, from: e.content.from, to: e.content.to, label: e.content.label }; }) };
    if (SHAPE === 'list') return { shape: 'list', fields: fields, items: ns.map(item) };
    if (SHAPE === 'table') {
      var columns = [{ key: 'name', name: 'Name', type: 'text' }, { key: 'color', name: 'Color', type: 'text' }];
      var rf = of(s, 'rowsfile')[0];
      if (rf) return { shape: 'table', fields: fields, columns: columns, rowsFile: rf.content.file };
      return { shape: 'table', fields: fields, columns: columns, rows: ns.map(function (n) { return [n.content.name, n.content.color || '']; }) };
    }
    return {
      shape: 'file', fields: fields,
      files: ns.filter(function (n) { return n.content.file; }).map(function (n) {
        var f = (s.files && s.files[n.content.file]) || {};
        return { key: n.id, mediaType: f.mediaType || 'application/octet-stream', bytes: f.bytes || 0, name: n.content.name, file: n.content.file };
      }),
    };
  },
  importData: function (s, input, ctx) {
    // 코어가 칸을 바꾸고 규정과 견주었으므로 항목에는 name 과 color 만 있고, 지시에는 place 와 options 만 있다. 상태를 보아야 아는 place.at 만 본다
    var d = input.data, ins = input.instructions || {}, opt = ins.options || {};
    if (ins.map || ins.drop) return fail('PLUGIN_FAILURE', 'map and drop reached the plugin');
    var items = d.shape === 'tree' ? (function walk(list) { return list.reduce(function (a, x) { return a.concat([x], walk(x.children || [])); }, []); })(d.roots) : d.shape === 'list' ? d.items : d.shape === 'graph' ? d.nodes : [];
    var stray = items.concat(d.shape === 'graph' ? d.edges : []).filter(function (it) {
      return Object.keys(it).some(function (k) { return ['id', 'children', 'from', 'to', 'name', 'color', 'label'].indexOf(k) < 0; });
    });
    if (stray.length) return fail('PLUGIN_FAILURE', 'a field this screen did not declare reached the plugin: ' + stray[0].id);
    if (opt.fail) return fail('INVALID_INPUT', 'options.fail is set, so this screen refuses the import');
    if (opt.spin) { for (;;) {} }
    var changes = [], ids = {}, n = 0;
    var place = ins.place || { mode: 'append' };
    var under = place.mode === 'under' ? place.at : null;
    if (under && !(s.records[under] && s.records[under].type === 'node')) return fail('INVALID_INPUT', 'place.at must be a node id of this screen');
    function temp() { n += 1; return '$~n' + n; }
    function ref(id) { return ids[id] || ctx.imported[id] || null; }
    function put(src, fields, parent) {
      var name = opt.blank ? '' : String(fields.name);
      var existing = ctx.imported[src];
      // 코어는 지금 상태에 있는 record 만 넘긴다. 그것을 믿고 고친다(없는 record 를 고치면 코어가 거절한다)
      if (existing) {
        changes.push({ id: existing, type: 'node', after: Object.assign({}, s.records[existing].content, { name: name }) });
        ids[src] = existing;
        return existing;
      }
      var c = { name: name, parent: parent || null, src: src };
      if (fields.color) c.color = fields.color;
      if (fields.file) c.file = fields.file;
      var t = temp();
      changes.push({ id: t, type: 'node', prefix: 'n', after: c });
      ids[src] = t;
      return t;
    }
    if (opt.big) changes.push({ id: '$~big', type: 'node', prefix: 'n', after: { name: 'big', blob: 'x'.repeat(9000000) } });
    if (d.shape === 'tree') {
      var queue = d.roots.map(function (r) { return { node: r, parent: under }; });
      while (queue.length) {
        var x = queue.shift();
        var id = put(x.node.id, x.node, x.parent);
        (x.node.children || []).forEach(function (c) { queue.push({ node: c, parent: id }); });
      }
      (d.links || []).forEach(function (l) { var a = ref(l.from), b = ref(l.to); if (a && b) changes.push({ id: temp(), type: 'edge', prefix: 'e', after: { from: a, to: b, label: l.label } }); });
    } else if (d.shape === 'list') d.items.forEach(function (it) { put(it.id, it, under); });
    else if (d.shape === 'graph') {
      d.nodes.forEach(function (it) { put(it.id, it, under); });
      d.edges.forEach(function (e) {
        var a = ref(e.from), b = ref(e.to);
        if (!a || !b) return;
        var ex = ctx.imported[e.id];
        if (ex) { ids[e.id] = ex; return; }
        var t = temp();
        changes.push({ id: t, type: 'edge', prefix: 'e', after: { from: a, to: b, label: e.label || '', src: e.id } });
        ids[e.id] = t;
      });
    } else if (d.shape === 'table') {
      if (d.rowsFile) put('rows', { name: 'rows of ' + d.rowsFile + ' select ' + JSON.stringify(ins.select || null) }, under);
      else {
        var ni = d.columns.findIndex(function (c) { return c.key === 'name'; });
        d.rows.forEach(function (r, i) { put('row' + (d.rowIndex ? d.rowIndex[i] : i), { name: ni >= 0 ? r[ni] : r.join(' ') }, under); });
      }
    } else if (d.shape === 'file') d.files.forEach(function (f) { put(f.key, { name: f.name, file: f.file }, under); });
    var dropped = opt.note ? [{ what: opt.note }] : [];
    return { changes: changes, summary: 'Imported ' + Object.keys(ids).length + ' items' + (ctx.preview ? ' (preview)' : ''), dropped: dropped, ids: ids };
  },
};
`;

const MANIFEST: Manifest = { id: 'aic.ex', version: '0.1.0', dataVersion: 1, title: 'Exchange test', license: 'Apache-2.0', logic: 'logic.js' } as Manifest;

/** 내보내는 모양이 shape 인 시험 패키지. id 는 aic.ex-<shape> 이다. extra 는 manifest 에 더할 칸(requires 같은 것)이다. */
export function exchangePlugin(shape: 'tree' | 'graph' | 'list' | 'table' | 'file', opts: { id?: string; badData?: boolean; manifest?: Partial<Manifest> } = {}): LoadedPlugin {
  const head = `globalThis.__exShape = ${JSON.stringify(shape)};\n${opts.badData ? 'globalThis.__exBadData = true;\n' : ''}`;
  return makePlugin({ ...MANIFEST, id: opts.id ?? `aic.ex-${shape}`, ...(opts.manifest ?? {}) } as Manifest, `${head}${CODE}`);
}
