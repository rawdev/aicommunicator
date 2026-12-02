#!/usr/bin/env node
// Makes the public tree of AIC from the committed HEAD and checks it before it goes to the public repository.
//
//   node scripts/export-public.mjs [out] [--test] [--force]
//
// out      Output folder. Default: ../aicommunicator-public (next to this repository). It must be outside this repository.
// --test   After the checks pass, run `npm ci` and `npm test` in the output folder.
// --force  Empty an existing output folder first. Without it, an existing non-empty folder is an error.
// --worktree  Export the working tree (tracked and untracked, not ignored) instead of HEAD. For checks before a commit.
//
// Extra private patterns (key prefixes, personal mail) that must not appear in the script itself are read from the
// file named by the environment variable AIC_EXPORT_PRIVATE_PATTERNS: one regular expression per line, # for comments.
//
// The rules live in private-rules.mjs and nowhere else. check-private.mjs (the git hooks) applies the same rules.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allPrivatePatterns, BIG, excluded, EXCLUDE, findProblems, nameProblems, textChecked } from './private-rules.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const out = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(repo, '..', 'aicommunicator-public'));

export { EXCLUDE };

/** Lines added to .gitignore in the public tree, so the same personal files stay out after development moves there. */
const GITIGNORE_EXTRA = ['', '# personal tool settings (kept out of the public repository)', '.mcp.json', '.claude/', '.agents/', 'aiakiv-verification-test.md', 'dev_blog/'];

function run(cmd, argv, opts = {}) {
  return execFileSync(cmd, argv, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30, ...opts });
}

function walk(dir, base = '') {
  const list = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) list.push(...walk(path.join(dir, e.name), rel));
    else list.push(rel);
  }
  return list;
}

/** Copies the committed HEAD into out, without the excluded paths. */
function exportTree() {
  const rel = path.relative(repo, out);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`The output folder must be outside the repository: ${out}`);
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    if (!flags.has('--force')) throw new Error(`The output folder is not empty: ${out}. Add --force to empty it`);
    for (const e of fs.readdirSync(out)) fs.rmSync(path.join(out, e), { recursive: true, force: true });
  }
  fs.mkdirSync(out, { recursive: true });
  const head = run('git', ['rev-parse', '--short', 'HEAD']).trim();
  if (flags.has('--worktree')) {
    // For checking before a commit: tracked and untracked (not ignored) files as they are on disk.
    for (const f of run('git', ['ls-files', '-co', '--exclude-standard']).split('\n').filter(Boolean)) {
      const src = path.join(repo, f);
      if (!fs.existsSync(src) || excluded(f)) continue; // deleted but not committed, or left out
      fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
      fs.copyFileSync(src, path.join(out, f));
    }
  } else {
    const dirty = run('git', ['status', '--porcelain']).trim();
    if (dirty) console.log('Note: the working tree has uncommitted changes. The export uses the committed HEAD only.');
    const tar = path.join(out, '.export.tar');
    // core.autocrlf=false: write the committed bytes (LF). With autocrlf=true git archive writes CRLF, and tests that
    // search source text for several lines then fail.
    run('git', ['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', tar, 'HEAD']);
    // A relative name, because GNU tar reads "F:" in a Windows path as a remote host.
    run('tar', ['-xf', '.export.tar'], { cwd: out });
    fs.rmSync(tar);
  }
  let removed = 0;
  for (const f of walk(out)) {
    if (excluded(f)) {
      fs.rmSync(path.join(out, f));
      removed++;
    }
  }
  for (const e of EXCLUDE.filter((x) => x.endsWith('/'))) fs.rmSync(path.join(out, e), { recursive: true, force: true });
  const gi = path.join(out, '.gitignore');
  fs.writeFileSync(gi, `${fs.readFileSync(gi, 'utf8').replace(/\s*$/, '\n')}${GITIGNORE_EXTRA.join('\n')}\n`);
  console.log(`Exported ${flags.has("--worktree") ? "the working tree at" : "HEAD"} ${head} to ${out} (left out ${removed} files)`);
  return head;
}

/** Relative markdown links that do not resolve. */
function brokenLinks(files) {
  const bad = [];
  for (const f of files.filter((x) => x.endsWith('.md'))) {
    const src = fs.readFileSync(path.join(out, f), 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const m of src.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const t = m[1];
      if (/^[a-z]+:/i.test(t) || t.startsWith('#') || t.startsWith('$') || !/[./]/.test(t)) continue;
      let target;
      try {
        target = decodeURI(t.split('#')[0]);
      } catch {
        target = t.split('#')[0];
      }
      if (!fs.existsSync(path.join(out, path.dirname(f), target))) bad.push(`${f} -> ${t}`);
    }
  }
  return bad;
}

function check() {
  const files = walk(out);
  const problems = [];
  const warnings = [];
  const privatePatterns = allPrivatePatterns();
  for (const f of files) {
    if (excluded(f)) problems.push(`${f}: excluded path is present`);
    const size = fs.statSync(path.join(out, f)).size;
    if (size > BIG) warnings.push(`${f}: large file (${(size / 1024 / 1024).toFixed(1)}MB)`);
    problems.push(...nameProblems(f, privatePatterns));
    if (!textChecked(f)) continue; // other files, and the files that hold the pattern lists themselves
    problems.push(...findProblems(f, fs.readFileSync(path.join(out, f), 'utf8'), privatePatterns));
  }
  for (const b of brokenLinks(files)) problems.push(`broken link: ${b}`);
  for (const w of warnings) console.log(`warning: ${w}`);
  if (problems.length) {
    // Print where, never the matched value.
    for (const p of problems) console.log(`problem: ${p}`);
    console.log(`Checks failed: ${problems.length} problems in ${files.length} files`);
    process.exit(1);
  }
  console.log(`Checks passed: ${files.length} files`);
}

function test() {
  for (const argv of [['ci'], ['test']]) {
    console.log(`> npm ${argv.join(' ')} (in ${out})`);
    const r = spawnSync('npm', argv, { cwd: out, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) {
      console.log(`npm ${argv.join(' ')} failed (${r.status})`);
      process.exit(r.status ?? 1);
    }
  }
}

exportTree();
check();
if (flags.has('--test')) test();
