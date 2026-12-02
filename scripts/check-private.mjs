#!/usr/bin/env node
// Checks what is about to be committed for secrets and private strings, with the same rules as export-public.mjs
// (private-rules.mjs). The git hooks written by install-hooks.mjs run it.
//
//   node scripts/check-private.mjs --staged            every added or changed staged file, and the commit author
//   node scripts/check-private.mjs --message <file>    the commit message in <file>
//
// It works on the git repository of the current folder. It fails closed: without the private patterns file named by
// AIC_EXPORT_PRIVATE_PATTERNS it refuses the commit. Problems are printed as file and line, never the matched value.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { allPrivatePatterns, BIG, excluded, findProblems, nameProblems, SECRET_PATTERNS, textChecked } from './private-rules.mjs';

const args = process.argv.slice(2);

function git(argv, opts = {}) {
  return execFileSync('git', argv, { maxBuffer: 1 << 30, ...opts });
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function patternsOrFail() {
  const file = process.env.AIC_EXPORT_PRIVATE_PATTERNS;
  if (!file) fail('Private check failed: AIC_EXPORT_PRIVATE_PATTERNS is not set. Set it to the private patterns file, or install the hooks with `npm run hooks -- <patterns file>`.');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail('Private check failed: the private patterns file named by AIC_EXPORT_PRIVATE_PATTERNS does not exist.');
  return allPrivatePatterns();
}

function report(problems, warnings, what) {
  for (const w of warnings) console.log(`warning: ${w}`);
  if (problems.length) {
    // Print where, never the matched value.
    for (const p of problems) console.log(`problem: ${p}`);
    console.log(`Private check failed: ${problems.length} problems in ${what}`);
    process.exit(1);
  }
}

/** Every added or changed staged file, and the commit author. */
function staged() {
  const privatePatterns = patternsOrFail();
  const problems = [];
  const warnings = [];
  // Public commits must not show a personal mail address.
  const author = git(['var', 'GIT_AUTHOR_IDENT'], { encoding: 'utf8' });
  if (!author.includes('users.noreply.github.com')) {
    problems.push('commit author: the author mail is not a users.noreply.github.com address (set git config user.email)');
  }
  const files = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const f of files) {
    if (excluded(f)) problems.push(`${f}: excluded path is staged`);
    problems.push(...nameProblems(f, privatePatterns));
    if (!textChecked(f)) {
      const size = Number(git(['cat-file', '-s', `:${f}`], { encoding: 'utf8' }).trim());
      if (size > BIG) warnings.push(`${f}: large file (${(size / 1024 / 1024).toFixed(1)}MB)`);
      continue; // other files, and the files that hold the pattern lists themselves
    }
    // The staged blob, not the file on disk: that is what the commit holds.
    const blob = git(['cat-file', 'blob', `:${f}`]);
    if (blob.length > BIG) warnings.push(`${f}: large file (${(blob.length / 1024 / 1024).toFixed(1)}MB)`);
    problems.push(...findProblems(f, blob.toString('utf8'), privatePatterns));
  }
  report(problems, warnings, `${files.length} files`);
  console.log(`Private check passed: ${files.length} files`);
}

/** The commit message. Lines git removes (comments, and everything below the scissors line of commit -v) are skipped. */
function message(file) {
  if (!file) fail('Usage: node scripts/check-private.mjs --message <file>');
  const privatePatterns = patternsOrFail();
  let text = fs.readFileSync(file, 'utf8');
  const scissors = text.search(/^# -+ >8 -+$/m);
  if (scissors >= 0) text = text.slice(0, scissors);
  const lines = text.split('\n').map((l) => (l.startsWith('#') ? '' : l));
  const problems = [];
  lines.forEach((line, i) => {
    for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) problems.push(`commit message:${i + 1}: looks like a ${what}`);
    for (const p of privatePatterns) if (p.re.test(line) && !p.allowLine?.test(line)) problems.push(`commit message:${i + 1}: ${p.what}`);
  });
  report(problems, [], 'the commit message');
  console.log('Private check passed: commit message');
}

if (args[0] === '--staged') staged();
else if (args[0] === '--message') message(args[1]);
else fail('Usage: node scripts/check-private.mjs --staged | --message <file>');
