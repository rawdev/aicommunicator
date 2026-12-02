// The rules that keep secrets and private strings out of the public repository. Used by export-public.mjs (when a
// public tree is made) and by check-private.mjs (the git pre-commit and commit-msg hooks), so both apply the same rules.
//
// Extra private patterns (key prefixes, personal mail) that must not appear in this file are read from the file named
// by the environment variable AIC_EXPORT_PRIVATE_PATTERNS: one regular expression per line, # for comments.
import fs from 'node:fs';

/** Paths left out of the public tree. A path ending in / is a folder. */
export const EXCLUDE = [
  'aiakiv-verification-test.md', // personal client settings and two key prefixes
  '.mcp.json', // personal AiAkiv project names
  '.claude/', // personal launch settings and copies of AiAkiv product skills
  '.agents/', // copies of AiAkiv product skills
  'dev_blog/', // AiAkiv promotion content made with AIC; not part of AIC (rawdev 2026-12-02)
];

/** Secret shapes. A hit fails the check. */
export const SECRET_PATTERNS = [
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
export const PRIVATE_PATTERNS = [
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

/** Files that hold the pattern lists themselves. Their file names are checked, their text is not. */
export const SELF = ['scripts/export-public.mjs', 'scripts/private-rules.mjs'];
/** Files whose text is checked. Other files get the file name check only. */
export const TEXT = /\.(md|txt|ts|mts|cts|js|mjs|cjs|json|jsonc|html|css|svg|yml|yaml|toml|cmd|ps1|sh|xml|csv)$|(^|\/)(LICENSE|NOTICE|\.gitignore|\.npmrc|\.editorconfig)$/i;
/** Files larger than this get a warning. */
export const BIG = 5 * 1024 * 1024;

/** The extra patterns from the file named by AIC_EXPORT_PRIVATE_PATTERNS. No variable means no extra patterns. */
export function privatePatternsFromEnv() {
  const file = process.env.AIC_EXPORT_PRIVATE_PATTERNS;
  if (!file) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l, i) => ({ re: new RegExp(l, 'i'), what: `private pattern ${i + 1} from AIC_EXPORT_PRIVATE_PATTERNS` }));
}

/** PRIVATE_PATTERNS and the extra ones from AIC_EXPORT_PRIVATE_PATTERNS. */
export function allPrivatePatterns() {
  return [...PRIVATE_PATTERNS, ...privatePatternsFromEnv()];
}

/** Whether rel (a path relative to the repository root, with /) is left out of the public tree. */
export function excluded(rel) {
  return EXCLUDE.some((e) => (e.endsWith('/') ? rel.startsWith(e) : rel === e));
}

/** Problems in a file name. Without privatePatterns, allPrivatePatterns() is used. */
export function nameProblems(rel, privatePatterns = allPrivatePatterns()) {
  const problems = [];
  for (const p of privatePatterns) if (p.re.test(rel) && !p.allowFile?.test(rel)) problems.push(`${rel}: file name has ${p.what}`);
  return problems;
}

/** Whether the text of rel is checked: a text file that does not hold the pattern lists. */
export function textChecked(rel) {
  return TEXT.test(rel) && !SELF.includes(rel);
}

/** Problems in the text of rel, as "rel:line: what". Never includes the matched value. */
export function findProblems(rel, text, privatePatterns = allPrivatePatterns()) {
  const problems = [];
  // Embedded base64 data (pictures in HTML) is left out: random letters there match names by chance.
  const lines = text.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:,').split('\n');
  lines.forEach((line, i) => {
    for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) problems.push(`${rel}:${i + 1}: looks like a ${what}`);
    for (const p of privatePatterns) {
      if (!p.re.test(line) || p.allowFile?.test(rel) || p.allowLine?.test(line)) continue;
      problems.push(`${rel}:${i + 1}: ${p.what}`);
    }
  });
  return problems;
}
