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
// The same script is used for every later sync, so the rules live here and nowhere else.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const out = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(repo, '..', 'aicommunicator-public'));

/** Paths left out of the public tree. A path ending in / is a folder. */
export const EXCLUDE = [
  'aiakiv-verification-test.md', // personal client settings and two key prefixes
  '.mcp.json', // personal AiAkiv project names
  '.claude/', // personal launch settings and copies of AiAkiv product skills
  '.agents/', // copies of AiAkiv product skills
  'dev_blog/', // AiAkiv promotion content made with AIC; not part of AIC (rawdev 2026-12-02)
];

/** Lines added to .gitignore in the public tree, so the same personal files stay out after development moves there. */
const GITIGNORE_EXTRA = ['', '# personal tool settings (kept out of the public repository)', '.mcp.json', '.claude/', '.agents/', 'aiakiv-verification-test.md', 'dev_blog/'];

/** Secret shapes. A hit fails the export. */
const SECRET_PATTERNS = [
  [/\bsk-(?!test)(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/, 'API key (sk-)'], // sk-test... is a test value
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'private key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./, 'JWT'],
  [/\b(?:mw|ak)_(?:live_|test_)?[A-Za-z0-9]{24,}/, 'AiAkiv key'],
  [/\bnpm_[A-Za-z0-9]{30,}/, 'npm token'],
  [/\bk2g_[A-Za-z0-9]{8,}/, 'AiAkiv API key'],
  [/postgres(?:ql)?:\/\/[^\s:@'"]+:[^\s@'"]+@(?!localhost|127\.0\.0\.1|host[:/]|[^\s/'"]*(?:example|\.test\b))/, 'database URL with password'], // test hosts are fine
];

/** Private names and paths. Each rule may allow some files or lines where the string is a real product feature. */
const PRIVATE_PATTERNS = [
  { re: /rawde(?!v)/i, what: 'personal user name' },
  { re: /rawdeveloper/i, what: 'personal mail name' },
  { re: /RAWDEV2/i, what: 'computer name' },
  { re: /Anuna/i, what: 'unpublished novel name' },
  // The X-K2G-Project header name is public (AiAkiv documents it). Everything else about K2G is internal.
  { re: /K2G/i, what: 'internal service name', allowLine: /X-K2G-/i },
  // Google Drive's Korean folder name is how the core detects a sync folder.
  { re: /내 드라이브/, what: 'personal drive path', allowFile: /^(packages\/core\/src\/store\/folders\.ts|tests\/storage\/routing\.test\.ts)$/, allowLine: /My Drive/ },
  { re: /[A-Z]:[\\/]Gemini\b/i, what: 'personal repository path' },
  { re: /[A-Z]:[\\/]Users[\\/](?!<|%|you|user|name|example)[A-Za-z0-9._-]+/i, what: 'personal home folder' },
  { re: /aiakiv-novel/i, what: 'private repository' },
  { re: /@gmail\.com/i, what: 'personal mail' },
];

const SELF = 'scripts/export-public.mjs';
const TEXT = /\.(md|txt|ts|mts|cts|js|mjs|cjs|json|jsonc|html|css|svg|yml|yaml|toml|cmd|ps1|sh|xml|csv)$|(^|\/)(LICENSE|NOTICE|\.gitignore|\.npmrc|\.editorconfig)$/i;
const BIG = 5 * 1024 * 1024;

function run(cmd, argv, opts = {}) {
  return execFileSync(cmd, argv, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30, ...opts });
}

function privatePatternsFromEnv() {
  const file = process.env.AIC_EXPORT_PRIVATE_PATTERNS;
  if (!file) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l, i) => ({ re: new RegExp(l, 'i'), what: `private pattern ${i + 1} from AIC_EXPORT_PRIVATE_PATTERNS` }));
}

function excluded(rel) {
  return EXCLUDE.some((e) => (e.endsWith('/') ? rel.startsWith(e) : rel === e));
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
  const privatePatterns = [...PRIVATE_PATTERNS, ...privatePatternsFromEnv()];
  for (const f of files) {
    if (excluded(f)) problems.push(`${f}: excluded path is present`);
    const size = fs.statSync(path.join(out, f)).size;
    if (size > BIG) warnings.push(`${f}: large file (${(size / 1024 / 1024).toFixed(1)}MB)`);
    for (const p of privatePatterns) if (p.re.test(f) && !p.allowFile?.test(f)) problems.push(`${f}: file name has ${p.what}`);
    if (!TEXT.test(f) || f === SELF) continue; // this script holds the pattern list itself
    const text = fs.readFileSync(path.join(out, f), 'utf8');
    // Embedded base64 data (pictures in HTML) is left out: random letters there match names by chance.
    const lines = text.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:,').split('\n');
    lines.forEach((line, i) => {
      for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) problems.push(`${f}:${i + 1}: looks like a ${what}`);
      for (const p of privatePatterns) {
        if (!p.re.test(line) || p.allowFile?.test(f) || p.allowLine?.test(line)) continue;
        problems.push(`${f}:${i + 1}: ${p.what}`);
      }
    });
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
