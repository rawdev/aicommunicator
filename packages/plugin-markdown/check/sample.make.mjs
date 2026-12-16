// Markdown 의 예제 둘(설계 문서, README)을 실제 코어로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-markdown/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4595). AI 의 조작은 MCP 의
// apply_operation 과 같은 Engine.apply 를 부르고, 사람의 말은 AI 가 옮겨 적은 human_words 로 남긴다. 사람이 고른 것은 화면의 계산(screen/pick.js 의
// selectionPayload)으로 만들어 shareSelection 으로 보낸다. 화면이 그렇게 보내는지는 check/core.check.mjs 가 본다.
// 끝나면 aic export-sample 과 같은 호스트 API(GET /api/documents/<작업 id>/sample, 사람 키)로 예제를 받아 쓴다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { fetchSample, writeSample } from '../../cli/src/sample.ts';
import { mdModel, mdParser } from '../src/md.js';
import { selectionPayload } from '../screen/pick.js';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4595);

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
const md = mdParser();
let reqNo = 0;

/** 작업 하나를 만들고 AI 와 사람이 그 작업에 하는 일을 돌려준다. */
async function work(title) {
  const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title, plugin: 'aic.markdown' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
  const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
  const latest = () => storage.transaction(doc, async (tx) => tx.latestRevision());
  const apply = async (ctx, steps, extra = {}) => {
    const r = await engine.apply(ctx, { requestId: `r-${(reqNo += 1)}`, base: await latest(), steps, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const text = async () => (await reads.readConcept(ai, null, null, { forScreen: true })).body.text;
  return {
    doc,
    text,
    /** AI 의 조작. words 는 AI 가 옮겨 적는 사람의 말, selection 은 원인이 된 선택 id 다. */
    ai: (steps, words = null, selection = null) => apply(ai, steps, { ...(words ? { humanWords: words } : {}), ...(selection ? { selection } : {}) }),
    /** 사람이 화면에서 고르고 말과 함께 보낸다. picks 는 화면이 메모리에 두는 고른 것(screen/pick.js 의 모양)이다. */
    select: async (picks, said) => {
      const model = mdModel(await text(), md);
      const rev = await latest();
      const payload = selectionPayload(model, picks(model), rev, 'md1', new Map());
      assert.equal(payload.items.length, picks(model).length);
      const r = await concepts.shareSelection(human, null, { base: rev, role: 'change', said, payload, records: ['md1'] });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.selection;
    },
    read: async () => (await reads.readConcept(ai)).text,
  };
}

async function save(doc, name) {
  const out = path.join(pluginDir, 'samples', `${name}.json`);
  const r = writeSample(out, await fetchSample(server.url, humanKey, doc));
  console.log(`${name}: ${r.chars} characters, ${r.revisions} revisions${r.warnings.length ? `, warnings: ${r.warnings.join(' / ')}` : ''}`);
  if (r.warnings.length) process.exitCode = 1;
}

/** 블록 하나를 찾는다. */
const blockOf = (model, test) => {
  const b = model.blocks.findIndex(test);
  assert.ok(b >= 0, 'block');
  return b;
};

const DESIGN = `# Upload service design

This note describes how the upload service receives a file, checks it and stores it.

## 1. Flow

\`\`\`mermaid
flowchart TD
  A["Receive the file"] --> B{"Is the file valid?"}
  B -- yes --> C["Store the file"]
  B -- no --> D["Reject with an error"]
  C --> E["Send the file id"]
\`\`\`

## 2. Messages

\`\`\`mermaid
sequenceDiagram
  participant C as Client
  participant U as Upload service
  participant S as Storage
  C->>U: POST /files
  U->>S: Put the file
  S-->>U: File id
  U-->>C: 201 Created with the file id
\`\`\`

## 3. Storage cost

The monthly cost of storage is

$$
C = \\sum_{i=1}^{n} s_i \\cdot p
$$

where $s_i$ is the size of file $i$ in GB and $p$ is the price per GB.

## 4. Limits

| Limit | Value |
|---|---|
| Largest file | 1 GB |
| Files per work | 10,000 |
`;

const README = `# filesync

filesync copies changed files from one folder to another.

## Install

\`\`\`sh
npm install -g filesync
\`\`\`

## Usage

\`\`\`sh
filesync ./photos ./backup
filesync ./photos ./backup --watch
\`\`\`

## Options

| Option | What it does |
|---|---|
| \`--watch\` | Keeps running and copies files as they change |
| \`--delete\` | Removes files from the target that are gone from the source |

## Roadmap

- [x] Copy changed files
- [x] Watch mode
- [ ] Skip files listed in .filesyncignore
- [ ] Show progress
`;

try {
  // 1. 설계 문서: AI 가 순서도와 메시지 그림과 수식이 든 문서를 쓰고, 사람이 순서도의 상자 하나와 글 몇 낱말을 골라 고치게 한다
  {
    const w = await work('Upload service design');
    await w.ai([{ op: 'doc.set', input: { text: DESIGN, title: 'Upload service design' } }], 'Write a short design note for the upload service, with the flow, the messages and how much storage costs.');
    // 사람이 순서도에서 "Is the file valid?" 상자를 누른다. 화면은 그림이 지닌 id(B)와 글, 그것을 쓴 그림 안의 줄(2번째 줄)을 준다
    const sel1 = await w.select(
      (m) => [{ type: 'mermaid-item', b: blockOf(m, (x) => x.kind === 'mermaid' && x.diagram === 'flowchart'), item: { type: 'node', id: 'B', label: 'Is the file valid?', rel: 2 } }],
      'Add a virus scan after this check, before the file is stored. An infected file is rejected too.',
    );
    const lines = (await w.text()).split('\n');
    const at = lines.indexOf('  B -- yes --> C["Store the file"]') + 1;
    await w.ai(
      [{ op: 'lines.set', input: { from: at, to: at, expect: '  B -- yes --> C["Store the file"]', text: '  B -- yes --> V["Scan for viruses"]\n  V -- clean --> C["Store the file"]\n  V -- infected --> D' } }],
      null,
      sel1,
    );
    // 사람이 수식 아래 문장에서 "the price per GB" 를 끌어 고른다
    const sel2 = await w.select(
      (m) => [{ type: 'text', b1: blockOf(m, (x) => x.kind === 'paragraph' && m.lines[x.from - 1].startsWith('where')), b2: blockOf(m, (x) => x.kind === 'paragraph' && m.lines[x.from - 1].startsWith('where')), text: 'the price per GB', before: 'in GB and $p$ is ', after: '.' }],
      'Say which storage class this price is for.',
    );
    await w.ai([{ op: 'doc.replace', input: { find: 'the price per GB.', with: 'the price per GB of the standard storage class.' } }], null, sel2);
    const text = await w.read();
    assert.match(text, /\n11 \|   V -- clean --> C\["Store the file"\]\n/);
    assert.match(text, /the price per GB of the standard storage class\./);
    await save(w.doc, 'design-doc');
  }

  // 2. README: 표의 줄, 코드 줄, 할 일 둘을 골라 고치게 한다
  {
    const w = await work('filesync README');
    await w.ai([{ op: 'doc.set', input: { text: README, title: 'filesync README' } }], 'Write a README for my filesync tool: install, usage, the two options and a roadmap.');
    const sel1 = await w.select(
      (m) => [{ type: 'block', b: blockOf(m, (x) => x.kind === 'table-row' && m.lines[x.from - 1].includes('--delete')) }],
      'Add a --dry-run option below this one. It only lists what would change.',
    );
    let lines = (await w.text()).split('\n');
    const row = lines.findIndex((x) => x.includes('`--delete`')) + 2;
    await w.ai([{ op: 'lines.set', input: { from: row, to: row - 1, text: '| `--dry-run` | Lists what would be copied or removed, and changes nothing |' } }], null, sel1);
    // 사람이 설치 코드의 줄 번호를 누른다(코드 블록 안의 1번째 줄)
    const sel2 = await w.select(
      (m) => [{ type: 'code-lines', b: blockOf(m, (x) => x.kind === 'code' && m.lines[x.from].startsWith('npm install')), a: 1, z: 1 }],
      'Most people run it without installing. Show npx first, then the global install.',
    );
    lines = (await w.text()).split('\n');
    const npm = lines.indexOf('npm install -g filesync') + 1;
    await w.ai([{ op: 'lines.set', input: { from: npm, to: npm, expect: 'npm install -g filesync', text: 'npx filesync ./photos ./backup\n# or install it once\nnpm install -g filesync' } }], null, sel2);
    // 사람이 할 일 둘을 Ctrl 로 함께 고른다
    const sel3 = await w.select(
      (m) => ['Skip files', 'Show progress'].map((t) => ({ type: 'block', b: blockOf(m, (x) => x.kind === 'list-item' && m.lines[x.from - 1].includes(t)) })),
      'Both are done now. Check them.',
    );
    lines = (await w.text()).split('\n');
    const skip = lines.indexOf('- [ ] Skip files listed in .filesyncignore') + 1;
    const progress = lines.indexOf('- [ ] Show progress') + 1;
    await w.ai(
      [
        { op: 'lines.set', input: { from: progress, to: progress, expect: '- [ ] Show progress', text: '- [x] Show progress' } },
        { op: 'lines.set', input: { from: skip, to: skip, expect: '- [ ] Skip files listed in .filesyncignore', text: '- [x] Skip files listed in .filesyncignore' } },
      ],
      null,
      sel3,
    );
    const text = await w.read();
    assert.match(text, /\| `--dry-run` \| Lists what would be copied/);
    assert.match(text, /\d+ \| npx filesync \.\/photos \.\/backup\n/);
    assert.doesNotMatch(text, /- \[ \]/);
    await save(w.doc, 'readme');
  }
} catch (e) {
  console.error(`Failed: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  await server.close();
  await storage.close();
}
process.exit(process.exitCode ?? 0);
