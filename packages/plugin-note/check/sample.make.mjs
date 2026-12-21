// 노트의 예제 둘(풀이와 첨삭, 짧은 보고서)을 실제 코어로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-note/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4599). AI 의 조작은 MCP 의
// apply_operation 과 같은 Engine.apply 를 부르고, 사람의 말은 AI 가 옮겨 적은 human_words 로 남긴다. 사람이 받아들이고 버리는 것은 화면의
// 카드가 보내는 mark.accept 와 mark.dismiss 를 사람으로 부른다. 사람이 고른 것은 화면(screen/main.js 의 payload)이 만드는 모양 그대로
// shareSelection 으로 보낸다. 화면이 그렇게 보내는지는 check/core.check.mjs 가 본다.
// 끝나면 aic export-sample 과 같은 호스트 API(GET /api/documents/<작업 id>/sample, 사람 키)로 예제를 받아 쓴다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { fetchSample, writeSample } from '../../cli/src/sample.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4599);

const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const concepts = new ConceptScreens(engine, reads);
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });
let reqNo = 0;

/** 작업 하나를 만들고 AI 와 사람이 그 작업에 하는 일을 돌려준다. */
async function work(title) {
  const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title, plugin: 'aic.note' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
  const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
  const latest = () => storage.transaction(doc, async (tx) => tx.latestRevision());
  const apply = async (ctx, steps, extra = {}) => {
    const r = await engine.apply(ctx, { requestId: `r-${(reqNo += 1)}`, base: await latest(), steps, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  // 사람의 변경은 사람의 층에 먼저 보이므로, 마지막에 한 쪽의 눈으로 읽는다
  let last = ai;
  const view = async () => (await reads.readConcept(last, null, null, { forScreen: true })).body;
  return {
    doc,
    view,
    /** AI 의 조작. words 는 AI 가 옮겨 적는 사람의 말, selection 은 원인이 된 선택 id 다. */
    ai: async (steps, words = null, selection = null) => { last = ai; return apply(ai, steps, { ...(words ? { humanWords: words } : {}), ...(selection ? { selection } : {}) }); },
    /** 사람이 카드의 버튼을 누른다. */
    person: async (steps) => { last = human; return apply(human, steps); },
    /** 사람이 화면에서 고르고 말과 함께 보낸다. items 는 화면이 보내는 고른 곳의 모양이다. */
    select: async (items, said) => {
      const rev = await latest();
      const payload = { format: 'aic.note/selection-1', rev, items };
      const records = [...new Set(items.map((x) => x.block ?? x.mark))];
      const r = await concepts.shareSelection(human, null, { base: rev, role: 'change', said, payload, records });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.selection;
    },
    read: async () => (await reads.readConcept(last)).text,
  };
}

async function save(doc, name) {
  const out = path.join(pluginDir, 'samples', `${name}.json`);
  const r = writeSample(out, await fetchSample(server.url, humanKey, doc));
  console.log(`${name}: ${r.chars} characters, ${r.revisions} revisions${r.warnings.length ? `, warnings: ${r.warnings.join(' / ')}` : ''}`);
  if (r.warnings.length) process.exitCode = 1;
}

/** 블록 글에서 quote 의 자리(고른 곳의 from, to). */
function at(text, quote) {
  const from = text.indexOf(quote);
  assert.ok(from >= 0, quote);
  return { from, to: from + quote.length, quote };
}

try {
  // 1. 풀이와 첨삭: 사람의 풀이를 AI 가 노트로 옮기고, 사람이 확인해 달라 하면 AI 가 선생님처럼 첨삭한다
  {
    const w = await work('Quadratic equation');
    await w.ai(
      [
        { op: 'note.set', input: { title: 'Solving x² − 5x + 6 = 0' } },
        { op: 'block.add', input: { kind: 'heading', text: 'Problem', level: 2 } },
        { op: 'block.add', input: { kind: 'text', text: 'Solve $x^2 - 5x + 6 = 0$ and check the roots with a table of $f(x) = x^2 - 5x + 6$.' } },
        { op: 'block.add', input: { kind: 'heading', text: 'My solution', level: 2 } },
        { op: 'block.add', input: { kind: 'text', text: 'I need two numbers with product **6** and sum **5**, so I factor the left side.' } },
        { op: 'block.add', input: { kind: 'math', tex: '\\begin{aligned} x^2 - 5x + 6 &= (x+2)(x-3) \\\\ &= 0 \\end{aligned}' } },
        { op: 'block.add', input: { kind: 'text', text: 'So the roots are $x = -2$ and $x = 3$.' } },
        { op: 'block.add', as: '$t', input: { kind: 'table', columns: [{ name: 'x', type: 'number' }, { name: 'f(x)', type: 'number' }], rows: [[0, 6], [1, 2], [2, 0], [3, 0], [4, 1], [5, 6]], caption: 'Values of f(x)' } },
        { op: 'block.add', input: { kind: 'chart', table: '$t', chart: { kind: 'line', x: 'x', y: ['f(x)'], title: 'f(x) = x² − 5x + 6' } } },
      ],
      'Put my solution of x^2 - 5x + 6 = 0 into a note: I factored it as (x+2)(x-3), so the roots are -2 and 3. Add a table of f(x) from 0 to 5 and a line chart.',
    );
    const v1 = await w.view();
    const sol = v1.blocks.find((b) => b.kind === 'text' && b.text.startsWith('I need'));
    const sel1 = await w.select([{ kind: 'block', block: sol.id }, { kind: 'block', block: v1.blocks.find((b) => b.kind === 'math').id }], 'Check my work like a teacher. Mark what is wrong.');
    const math = v1.blocks.find((b) => b.kind === 'math');
    const roots = v1.blocks.find((b) => b.kind === 'text' && b.text.startsWith('So the roots'));
    const table = v1.blocks.find((b) => b.kind === 'table');
    const heading = v1.blocks.find((b) => b.kind === 'heading' && b.text === 'My solution');
    await w.ai(
      [
        { op: 'mark.add', input: { block: sol.id, kind: 'replace', quote: 'product **6** and sum **5**', text: 'product **6** and sum **-5**', comment: 'In x² − 5x + 6 the middle coefficient is −5, so the two numbers add up to −5.' } },
        { op: 'mark.add', input: { block: math.id, kind: 'replace', quote: '(x+2)', text: '(x-2)', comment: 'Expand (x+2)(x-3): you get x² − x − 6, not x² − 5x + 6.' } },
        { op: 'mark.add', input: { block: roots.id, kind: 'replace', quote: '$x = -2$', text: '$x = 2$', comment: 'This follows from the corrected factor.' } },
        { op: 'mark.add', input: { block: table.id, kind: 'replace', row: 5, column: 'f(x)', text: '2', comment: '4² − 5·4 + 6 = 2.' } },
        { op: 'mark.add', input: { block: table.id, kind: 'comment', row: 3, comment: 'Good: f(2) = 0 shows that 2 is a root.' } },
        { op: 'mark.add', input: { block: heading.id, kind: 'ink', strokes: [[[0.02, 0.55], [0.06, 0.85], [0.14, 0.1]]], comment: 'The method is right: factor, then set each factor to zero.' } },
      ],
      null,
      sel1,
    );
    const v2 = await w.view();
    const markOf = (block, kind, quote) => v2.marks.find((m) => m.block === block && m.kind === kind && (quote === undefined || m.anchor.quote === quote));
    // 사람이 카드를 받아들이고 버린다
    await w.person([{ op: 'mark.accept', input: { mark: markOf(sol.id, 'replace').id } }]);
    await w.person([{ op: 'mark.accept', input: { mark: markOf(math.id, 'replace').id } }]);
    await w.person([{ op: 'mark.accept', input: { mark: markOf(roots.id, 'replace').id } }]);
    await w.person([{ op: 'mark.accept', input: { mark: markOf(table.id, 'replace').id } }]);
    await w.person([{ op: 'mark.dismiss', input: { mark: markOf(heading.id, 'ink').id } }]);
    // 사람이 고친 수식의 부분을 골라 묻는다
    const v3 = await w.view();
    const tex = v3.blocks.find((b) => b.id === math.id).tex;
    assert.match(tex, /\(x-2\)\(x-3\)/);
    const sel2 = await w.select([{ kind: 'math', block: math.id, ...at(tex, '(x-2)(x-3)') }], 'Show the expansion of this product as a check, under the formula.');
    await w.ai([{ op: 'block.add', input: { kind: 'math', after: math.id, tex: '(x-2)(x-3) = x^2 - 3x - 2x + 6 = x^2 - 5x + 6', caption: 'Check by expanding' } }], null, sel2);
    const text = await w.read();
    assert.match(text, /\(x-2\)\(x-3\) = x\^2 - 3x - 2x \+ 6/);
    assert.match(text, /\$x = 2\$ and \$x = 3\$/);
    await save(w.doc, 'worked-solution');
  }

  // 2. 짧은 보고서: 표와 표를 그리는 막대 차트와 증가율 수식, AI 의 첨삭, 사람이 차트의 막대와 표의 행을 골라 고치게 한다
  {
    const w = await work('Quarterly sales report');
    await w.ai(
      [
        { op: 'note.set', input: { title: 'Sales report, first half' } },
        { op: 'block.add', input: { kind: 'text', text: 'Sales grew in every quarter. The new **online shop** opened in Q2 and brought most of the growth.' } },
        { op: 'block.add', as: '$t', input: { kind: 'table', columns: [{ name: 'Quarter', type: 'text' }, { name: 'Store', type: 'number', unit: 'k$' }, { name: 'Online', type: 'number', unit: 'k$' }], rows: [['Q1', 120, 0], ['Q2', 126, 34], ['Q3', 131, null], ['Q4', 140, 71]], caption: 'Sales by quarter' } },
        { op: 'block.add', input: { kind: 'chart', table: '$t', chart: { kind: 'bar', x: 'Quarter', y: ['Store', 'Online'], stacked: true, title: 'Sales by quarter (k$)' } } },
        { op: 'block.add', input: { kind: 'heading', text: 'Growth', level: 2 } },
        { op: 'block.add', input: { kind: 'math', tex: 'g = \\frac{S_{Q4} - S_{Q1}}{S_{Q1}} = \\frac{211 - 120}{120} \\approx 76\\%' } },
        { op: 'block.add', input: { kind: 'text', text: 'Store sales alone grew by about 17%, so the shop is not the only reason.' } },
      ],
      'Make a one-page sales report: store and online sales per quarter in a table and a stacked bar chart, and the growth from Q1 to Q4 as a formula.',
    );
    const v1 = await w.view();
    const table = v1.blocks.find((b) => b.kind === 'table');
    const last = v1.blocks.at(-1);
    const first = v1.blocks[0];
    await w.ai(
      [
        { op: 'mark.add', input: { block: table.id, kind: 'comment', row: 3, column: 'Online', comment: 'Online sales of Q3 are missing. The chart shows no online bar for Q3.' } },
        { op: 'mark.add', input: { block: first.id, kind: 'replace', quote: 'brought most of the growth', text: 'brought about 80% of the growth', comment: 'A number says more than "most".' } },
        { op: 'mark.add', input: { block: last.id, kind: 'underline', quote: 'about 17%', comment: '(140 − 120) / 120 ≈ 16.7%.' } },
      ],
      'Read it once more and suggest what to make clearer.',
    );
    const v2 = await w.view();
    await w.person([{ op: 'mark.accept', input: { mark: v2.marks.find((m) => m.kind === 'replace').id } }]);
    // 사람이 차트의 Q3 막대와 표의 Q3 행을 함께 고른다
    const chart = v2.blocks.find((b) => b.kind === 'chart');
    const sel = await w.select([{ kind: 'value', block: chart.id, row: 3, column: 'Online' }, { kind: 'row', block: table.id, row: 3 }], 'Online sales in Q3 were 52. Fill it in.');
    await w.ai([{ op: 'cells.set', input: { block: table.id, cells: [{ row: 3, column: 'Online', value: 52 }] } }], null, sel);
    const v3 = await w.view();
    await w.ai([{ op: 'mark.remove', input: { mark: v3.marks.find((m) => m.kind === 'comment' && m.state === 'open').id } }]);
    const text = await w.read();
    assert.match(text, /Q3 \| 131 \| 52/);
    assert.match(text, /about 80% of the growth/);
    await save(w.doc, 'short-report');
  }
} catch (e) {
  console.error(`Failed: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  await server.close();
  await storage.close();
}
process.exit(process.exitCode ?? 0);
