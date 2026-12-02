#!/usr/bin/env node
// Writes the git hooks that run check-private.mjs before each commit in this repository.
//
//   node scripts/install-hooks.mjs <private patterns file>      (or: npm run hooks -- <private patterns file>)
//
// pre-commit checks the staged files and the commit author, commit-msg checks the message. The hooks set
// AIC_EXPORT_PRIVATE_PATTERNS to the given file unless it is already set. Running this again overwrites both hooks.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/install-hooks.mjs <private patterns file>');
  process.exit(1);
}
const patterns = path.resolve(arg).replace(/\\/g, '/');
if (!fs.existsSync(patterns) || !fs.statSync(patterns).isFile()) {
  console.error('The private patterns file does not exist. Give the path of an existing file.');
  process.exit(1);
}

// git rev-parse --git-path follows core.hooksPath and worktrees.
const hooks = path.resolve(repo, execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: repo, encoding: 'utf8' }).trim());
fs.mkdirSync(hooks, { recursive: true });

/** A sh string literal, for Git for Windows sh and other sh. */
const quoted = `'${patterns.replace(/'/g, `'\\''`)}'`;

function hook(command) {
  return [
    '#!/bin/sh',
    '# Written by scripts/install-hooks.mjs. Run it again to change this hook.',
    'if [ -z "$AIC_EXPORT_PRIVATE_PATTERNS" ]; then',
    `  AIC_EXPORT_PRIVATE_PATTERNS=${quoted}`,
    '  export AIC_EXPORT_PRIVATE_PATTERNS',
    'fi',
    `exec node scripts/check-private.mjs ${command}`,
    '',
  ].join('\n');
}

for (const [name, command] of [
  ['pre-commit', '--staged'],
  ['commit-msg', '--message "$1"'],
]) {
  const file = path.join(hooks, name);
  fs.writeFileSync(file, hook(command), { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  console.log(`Wrote ${file}`);
}
