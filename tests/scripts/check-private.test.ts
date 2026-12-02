// scripts/check-private.mjs, which the git hooks run before each commit. Each test makes a temporary git repository,
// stages files there and runs the script in it with a temporary patterns file (never the real one).
// The secret-shaped values are put together at run time so that this file itself passes the check.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'check-private.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-check-private-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const patterns = path.join(root, 'patterns.txt');
const own = `fake${'private'}`; // what the test patterns file looks for
fs.writeFileSync(patterns, `# test patterns\n${own}-[0-9]+\n`);

const NOREPLY = '12345+someone@users.noreply.github.com';
let n = 0;

/** A new git repository with the given files staged. */
function repo(files: Record<string, string>, email = NOREPLY) {
  const dir = path.join(root, `repo-${(n += 1)}`);
  fs.mkdirSync(dir);
  const git = (...argv: string[]) => execFileSync('git', argv, { cwd: dir, env: cleanEnv(), encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'someone');
  git('config', 'user.email', email);
  git('config', 'core.autocrlf', 'false');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  if (Object.keys(files).length) git('add', '-A');
  return dir;
}

/** The environment without git variables that would point the script at another repository or author. */
function cleanEnv(extra: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|INDEX_FILE|WORK_TREE|AUTHOR_|COMMITTER_)/.test(k)) delete env[k];
  env.AIC_EXPORT_PRIVATE_PATTERNS = patterns;
  return { ...env, ...extra };
}

function run(dir: string, argv: string[], env = cleanEnv()) {
  const r = spawnSync(process.execPath, [script, ...argv], { cwd: dir, env, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const fakeKey = `sk-${'A1b2C3d4'.repeat(4)}`;
const mail = `someone@${'gmail'}.com`;

describe('check-private --staged', () => {
  test('a clean file passes', () => {
    const r = run(repo({ 'src/a.ts': 'export const a = 1;\n', 'README.md': '# Hello\n' }), ['--staged']);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Private check passed: 2 files/);
  });

  test('a staged file with an sk- key fails, and the value is not printed', () => {
    const r = run(repo({ 'src/a.ts': `const ok = 1;\nconst key = '${fakeKey}';\n` }), ['--staged']);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /problem: src\/a\.ts:2: looks like a API key \(sk-\)/);
    assert.match(r.out, /Private check failed: 1 problems in 1 files/);
    assert.ok(!r.out.includes(fakeKey));
  });

  test('a staged file with a personal mail fails', () => {
    const r = run(repo({ 'docs/a.md': `write to ${mail}\n` }), ['--staged']);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /problem: docs\/a\.md:1: personal mail/);
    assert.ok(!r.out.includes(mail));
  });

  test('a line the rule allows passes', () => {
    const r = run(repo({ 'docs/a.md': 'Send the X-K2G-Project header.\n' }), ['--staged']);
    assert.equal(r.status, 0, r.out);
  });

  test('a pattern from the patterns file fails, in the text and in the file name', () => {
    const r = run(repo({ 'a.txt': `see ${own}-42\n`, [`${own}-7.png`]: 'x' }), ['--staged']);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /problem: a\.txt:1: private pattern 1 from AIC_EXPORT_PRIVATE_PATTERNS/);
    assert.match(r.out, /problem: [a-z]+-7\.png: file name has private pattern 1/);
  });

  test('the staged content is checked, not the file on disk', () => {
    const dir = repo({ 'a.md': `${mail}\n` });
    fs.writeFileSync(path.join(dir, 'a.md'), 'clean now but not staged\n');
    assert.equal(run(dir, ['--staged']).status, 1);
  });

  test('an excluded path fails', () => {
    const r = run(repo({ '.mcp.json': '{}\n' }), ['--staged']);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /problem: \.mcp\.json: excluded path is staged/);
  });

  test('the files that hold the rules are not checked for text', () => {
    const r = run(repo({ 'scripts/private-rules.mjs': `// ${mail}\n` }), ['--staged']);
    assert.equal(r.status, 0, r.out);
  });

  test('a missing patterns file fails closed', () => {
    const dir = repo({ 'a.md': 'clean\n' });
    const missing = run(dir, ['--staged'], cleanEnv({ AIC_EXPORT_PRIVATE_PATTERNS: path.join(root, 'no-such-file.txt') }));
    assert.equal(missing.status, 1, missing.out);
    assert.match(missing.out, /does not exist/);
    const env = cleanEnv();
    delete env.AIC_EXPORT_PRIVATE_PATTERNS;
    const unset = run(dir, ['--staged'], env);
    assert.equal(unset.status, 1, unset.out);
    assert.match(unset.out, /AIC_EXPORT_PRIVATE_PATTERNS is not set/);
  });

  test('an author mail that is not a noreply address fails', () => {
    const r = run(repo({ 'a.md': 'clean\n' }, 'someone@example.com'), ['--staged']);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /problem: commit author/);
  });
});

describe('check-private --message', () => {
  const dir = repo({});
  const msg = (text: string) => {
    const file = path.join(dir, `msg-${(n += 1)}.txt`);
    fs.writeFileSync(file, text);
    return file;
  };

  test('a clean message passes', () => {
    const r = run(dir, ['--message', msg('Fix the link check\n\nMore words.\n')]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Private check passed: commit message/);
  });

  test('a message with a secret or a private string fails', () => {
    const key = run(dir, ['--message', msg(`Add key\n\n${fakeKey}\n`)]);
    assert.equal(key.status, 1, key.out);
    assert.match(key.out, /problem: commit message:3: looks like a API key/);
    const mine = run(dir, ['--message', msg(`Thanks ${own}-9\n`)]);
    assert.equal(mine.status, 1, mine.out);
    assert.match(mine.out, /problem: commit message:1: private pattern 1/);
  });

  test('comment lines and the diff below the scissors line are skipped', () => {
    const r = run(dir, ['--message', msg(`Remove a line\n# ${mail}\n# ------------------------ >8 ------------------------\n-${fakeKey}\n`)]);
    assert.equal(r.status, 0, r.out);
  });
});
