#!/usr/bin/env node
// Checks the documents against the code and against each other. It changes nothing.
//
//   node scripts/docs-check.mjs                 checks this repository
//   node scripts/docs-check.mjs --site <dir>    also checks llms.txt in the registry site's web folder
//
// 1. Runner limits. The numbers in the plugin guides, the design table and the plugin template must match the
//    constants in packages/core/src/runner/runner.ts and packages/core/src/engine/engine.ts. Each place is a
//    pattern below. If a sentence is reworded, its pattern no longer matches and the check says so: update the
//    pattern here in the same commit. History and drafts are not checked, because they keep the numbers of their day.
// 2. Korean and English pairs. Every file in docs/ko/{design,guide,history,plugins} has an English file with the
//    same name (the Korean plugin guide pairs with packages/cli/plugin-guide.md), and each pair has the same number
//    of headings. A draft without an English file is a note, not a problem.
// 3. llms.txt (with --site). Every .md in the web folder is linked from llms.txt, and every top-level .md that
//    llms.txt links exists there (links with a deeper path, such as the plugin guide on GitHub, are not checked).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const problems = [];
const notes = [];

// ---- 1. Runner limits -------------------------------------------------------------------------------------------

function codeLimits() {
  const runner = read('packages/core/src/runner/runner.ts');
  const engine = read('packages/core/src/engine/engine.ts');
  const num = (s) => Number(s.replace(/_/g, ''));
  const def = runner.match(/DEFAULT_LIMITS: Limits = \{([^}]*)\}/);
  const stack = runner.match(/setMaxStackSize\((\d+) \* 1024\)/);
  const budget = engine.match(/const REQUEST_BUDGET_MS = ([\d_]+);/);
  if (!def || !stack || !budget) throw new Error('docs-check: could not read the limit constants from runner.ts or engine.ts');
  const field = (name, mb) => {
    const m = def[1].match(new RegExp(`${name}: ([\\d_]+)${mb ? ' \\* 1024 \\* 1024' : ''}`));
    if (!m) throw new Error(`docs-check: could not read ${name} in DEFAULT_LIMITS`);
    return num(m[1]);
  };
  return {
    time: field('timeoutMs') / 1000,
    mem: field('memoryBytes', true),
    stack: num(stack[1]) / 1024,
    result: field('maxResultBytes', true),
    request: num(budget[1]) / 1000,
  };
}

// Each entry: a file, a pattern, and the limit each captured number stands for.
const T = '([\\d.]+)';
const rows = (labels) => Object.entries(labels).map(([key, label]) => [new RegExp(`^\\| ${label} \\| ${T}(?: seconds|초|MB) \\|`, 'm'), [key]]);
const EN_TABLE = { time: 'Time for one call', mem: 'Memory for one call', stack: 'Stack', result: 'Return value \\(JSON text\\)', request: 'All operation handling for one request' };
const LIMIT_PLACES = [
  ['packages/cli/plugin-guide.md', [
    ...rows(EN_TABLE),
    [new RegExp(`The ${T}-second limit and the return value limit apply to each record`), ['time']],
    [new RegExp(`Do not go over ${T} seconds per call or ${T}MB per return value`), ['time', 'result']],
    [new RegExp(`\\(the limit is ${T} seconds, section 3\\.2\\)`), ['time']],
    [new RegExp(`same runner as \`plan\` \\(${T} seconds, ${T}MB, ${T}MB return value, and ${T} seconds for one request\\)`), ['time', 'mem', 'result', 'request']],
    [new RegExp(`It went over one of ${T} seconds, ${T}MB, or ${T}MB of stack`), ['time', 'mem', 'stack']],
    [new RegExp(`One call has ${T} seconds, ${T}MB of memory, a ${T}MB stack and an ${T}MB return value\\. All operation handling of one request has ${T} seconds`), ['time', 'mem', 'stack', 'result', 'request']],
  ]],
  ['docs/ko/guide/plugin-guide.md', [
    ...rows({ time: '한 번 부를 때의 시간', mem: '한 번 부를 때의 메모리', stack: '스택', result: '돌려주는 값\\(JSON 글\\)', request: '요청 하나의 operation 처리 전체' }),
    [new RegExp(`${T}초 한도와 돌려주는 값의 한도는`), ['time']],
    [new RegExp(`한 번 부를 때 ${T}초, 돌려주는 값 ${T}MB 를 넘지 않습`), ['time', 'result']],
    [new RegExp(`\\(한도는 ${T}초, 3\\.2절\\)`), ['time']],
    [new RegExp(`같은 실행기에서 돕니다\\(${T}초, ${T}MB, 돌려주는 값 ${T}MB, 요청 하나에 ${T}초\\)`), ['time', 'mem', 'result', 'request']],
    [new RegExp(`${T}초, ${T}MB, 스택 ${T}MB 가운데 하나를 넘었습니다`), ['time', 'mem', 'stack']],
    [new RegExp(`한 번 부를 때 ${T}초, 메모리 ${T}MB, 스택 ${T}MB, 돌려주는 값 ${T}MB 입니다\\. 요청 하나의 operation 처리 전체는 ${T}초`), ['time', 'mem', 'stack', 'result', 'request']],
  ]],
  ['docs/en/design/plugin-system.md', rows({ ...EN_TABLE, result: 'Returned value \\(JSON text\\)', request: 'All operation processing for one request' })],
  ['docs/ko/design/plugin-system.md', rows({ time: '한 번의 호출 시간', mem: '한 번의 호출 메모리', stack: '스택', result: '돌려주는 값\\(JSON 글\\)', request: '요청 하나의 조작 처리 전체' })],
  ['packages/cli/template/plugin/logic.js', [
    [new RegExp(`within ${T} seconds, ${T}MB of memory and ${T}MB of returned JSON\\. plan, validate and extractRefs of one request share ${T} seconds`), ['time', 'mem', 'result', 'request']],
  ]],
];

function checkLimits() {
  const want = codeLimits();
  for (const [file, places] of LIMIT_PLACES) {
    const text = read(file);
    for (const [re, keys] of places) {
      const m = text.match(re);
      if (!m) {
        problems.push(`${file}: the limit sentence /${re.source}/ was not found. If it was reworded, update its pattern in scripts/docs-check.mjs`);
        continue;
      }
      const line = text.slice(0, m.index).split('\n').length;
      keys.forEach((key, i) => {
        const got = Number(m[i + 1]);
        if (got !== want[key]) problems.push(`${file}:${line}: ${key} is ${got} in the document but ${want[key]} in the code`);
      });
    }
  }
  return want;
}

// ---- 2. Korean and English pairs --------------------------------------------------------------------------------

function headings(text) {
  let fence = false;
  let n = 0;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    else if (!fence && /^#{1,6} /.test(line)) n++;
  }
  return n;
}

function checkPairs() {
  const pairs = [
    ['README.ko.md', 'README.md'],
    ['CONTRIBUTING.ko.md', 'CONTRIBUTING.md'],
    ['SECURITY.ko.md', 'SECURITY.md'],
  ];
  for (const dir of ['design', 'guide', 'history', 'plugins']) {
    for (const name of fs.readdirSync(path.join(root, 'docs/ko', dir))) {
      if (!name.endsWith('.md')) continue;
      const ko = `docs/ko/${dir}/${name}`;
      const en = dir === 'guide' && name === 'plugin-guide.md' ? 'packages/cli/plugin-guide.md' : `docs/en/${dir}/${name}`;
      if (!fs.existsSync(path.join(root, en))) {
        if (name.startsWith('draft_')) notes.push(`${ko} has no English file`);
        else problems.push(`${ko} has no English file at ${en}`);
        continue;
      }
      pairs.push([ko, en]);
    }
  }
  for (const [ko, en] of pairs) {
    const a = headings(read(ko));
    const b = headings(read(en));
    if (a !== b) problems.push(`${ko} has ${a} headings but ${en} has ${b}`);
  }
  return pairs.length;
}

// ---- 3. llms.txt ------------------------------------------------------------------------------------------------

function checkLlms(dir) {
  const llms = path.join(dir, 'llms.txt');
  if (!fs.existsSync(llms)) {
    problems.push(`${llms} does not exist`);
    return;
  }
  const text = fs.readFileSync(llms, 'utf8');
  const linked = new Set([...text.matchAll(/\]\(https?:\/\/[^/)]+\/([^/)\s?#]+\.md)\)/g)].map((m) => m[1]));
  for (const name of linked) if (!fs.existsSync(path.join(dir, name))) problems.push(`llms.txt links ${name}, which is not in ${dir}`);
  for (const name of fs.readdirSync(dir)) if (name.endsWith('.md') && !linked.has(name)) problems.push(`llms.txt does not link ${name}`);
}

// ---- run --------------------------------------------------------------------------------------------------------

const args = process.argv.slice(2);
const siteAt = args.indexOf('--site');
const limits = checkLimits();
const pairCount = checkPairs();
if (siteAt >= 0) {
  if (!args[siteAt + 1]) throw new Error('docs-check: --site needs the web folder of the registry site');
  checkLlms(path.resolve(args[siteAt + 1]));
}
for (const n of notes) console.log(`note: ${n}`);
for (const p of problems) console.log(`problem: ${p}`);
console.log(`limits in code: ${limits.time} s, ${limits.mem}MB, stack ${limits.stack}MB, return ${limits.result}MB, request ${limits.request} s; ${pairCount} Korean and English pairs`);
if (problems.length) {
  console.log(`Docs check failed: ${problems.length} problems`);
  process.exit(1);
}
console.log('Docs check passed');
