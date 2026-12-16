# Contributing to AIC

[한국어](CONTRIBUTING.ko.md)

Thank you for your interest. AIC is young and its design still moves, so please read this short page first.

## Ways to help

- **Report a bug or ask a question**: open an issue. Say what you did, what you expected, what happened, your
  operating system, your Node.js version and the `aic --version` output. If the AI chat app matters, name it.
- **Make a plugin**: a new concept screen does not need to live in this repository. Make it with `aic plugin new`,
  follow `aic plugin guide` ([packages/cli/plugin-guide.md](packages/cli/plugin-guide.md)), and publish it on the
  registry site [aic.aiakiv.net](https://aic.aiakiv.net). If the core is missing something your plugin needs, open
  an issue that describes the need.
- **Change the core or an official plugin**: open an issue first for anything larger than a small fix, so we can
  agree on the direction before you spend time on it.
- **Improve the documents**: fixes to the English or Korean documents are welcome.

## Before you open a pull request

1. Use Node.js 22.13 or later, then run `npm ci`.
2. Run `npm test` and `npm run typecheck`. Both must pass. Browser checks (`npm run check:screen`) are needed only
   when you change a screen.
3. Add or update tests for the behavior you change. Tests live in `tests/` and next to the code
   (`packages/**/*.test.ts`).
4. Keep a pull request to one topic and explain why the change is needed.

Maintainers who commit to this repository directly install the git hooks with `npm run hooks -- <patterns file>`.
The hooks check every commit for secrets and private strings (`scripts/check-private.mjs`). Contributors who do
not have the patterns file can skip this step: a maintainer checks each pull request before merging it.

## Documents

- Design documents are written in Korean first (`docs/ko/`) and translated to English (`docs/en/`) with the same
  file name. If you change a design document in one language, say so in the pull request; we keep the other
  language in step.
- `docs/*/design/` describes how each feature works now. `docs/*/history/` keeps the numbered discussions and the
  decision log `999_decisions.md`; we add to them rather than rewrite them.
- `records/` holds experiment logs and reviews as they were written. They are not edited.
- When a draft in `history/draft_*.md` is built, update the status line at its top and move how it works now into
  the `design/` documents. Behavior that plugin makers need also goes into the plugin guide
  (`packages/cli/plugin-guide.md`, `docs/ko/guide/plugin-guide.md`).
- After changing documents or the runner limits, run `npm run check:docs`. It checks that the limit numbers in the
  guides, the design documents and the plugin template match the code, and that each Korean document has its
  English pair.

## Writing style

Use plain words and short sentences. In English documents and in text that users or the AI read, avoid jargon and
em dashes. Text that a plugin or the core shows to the AI is in English.

## License

By contributing, you agree that your contribution is licensed under the MIT License for code, and CC BY 4.0
for documents and examples, the same as the rest of the repository.
