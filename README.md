# AiCommunicator (AIC)

[한국어](README.ko.md)

AIC is a tool where an AI and a person work while looking at the same picture of the work. We call that picture a
**concept screen**. A story becomes a list of facts and scenes, a plan becomes a task tree, a design becomes the
real HTML page, a sound becomes layers and curves. The person sees and points at the screen in a browser. The AI
reads and edits the same screen through MCP. Both of you change the same thing, so you can check that you mean the
same thing before anything is built.

Everything runs on your own computer. Your works are stored in a local database (SQLite by default; PostgreSQL,
MySQL and SQL Server also work). Concept screens are plugins, so anyone can add a new kind of screen and share it on
the plugin registry site.

## How it works

- **Core** (`packages/core`): a local server. It keeps every work as a history of changes, merges the person's and
  the AI's edits, runs plugin logic in a sandbox, and serves the MCP tools the AI calls.
- **Host screen** (`packages/host-ui`): the browser page. It shows the plugin screen, the memo box, the artifacts and
  the history, and lets you switch between screens of one work.
- **Plugins** (`packages/plugin-*`): each one is a concept screen with its own records, operations, screen and
  guide for the AI. A work can use several plugins and move between them.
- **The AI** connects through the `aic` MCP server. It reads the screen, sends operations, and answers what you
  point at. A cursor makes sure only one side edits at a time.
- **External links**: a plugin can send its result to another service (for example AiAkiv) through four MCP tools
  that the service implements. The spec is [link-tools.md](docs/en/plugins/link-tools.md).

The design, by feature, is in [docs/en/design](docs/en/design/overview.md).

## Install and use

You need Node.js 22.13 or later.

```bash
npm i -g aicommunicator
aic setup claude-desktop   # or claude-code, codex, gemini-cli
```

Restart your AI chat app and tell the AI something like "Let's make a presentation with AIC". The AI opens the
screen in your browser. The full guide for users, including every `aic` command, is
[packages/cli/README.md](packages/cli/README.md).

## Run from source

```bash
npm ci
npm start        # starts the core from source on port 4320
npm test         # builds the plugins, then runs all tests
npm run typecheck
```

`npm run build` makes the install package in `packages/cli/dist`.

## Make a plugin

Run `aic plugin new` to start from the template, and read `aic plugin guide`
([packages/cli/plugin-guide.md](packages/cli/plugin-guide.md)). The guide covers the manifest, the logic that runs
in the core, the screen, the AI guide, testing, and publishing to the registry site
[aic.aiakiv.net](https://aic.aiakiv.net). The official plugins in `packages/plugin-*` are full examples, and the
design of each one is in [docs/en/plugins](docs/en/plugins/README.md).

## Repository layout

| Path | What is there |
| --- | --- |
| `packages/` | The core, the host screen, the `aic` command, the plugin SDK and manifest checks, the link protocol, and the official plugins |
| `tests/` | Conformance, end-to-end, storage and browser tests |
| `docs/en/`, `docs/ko/` | Documents in English and Korean with the same file names. `guide/` is for users, `design/` is the current design by feature, `plugins/` is the design of each plugin, `history/` is the numbered design discussion and the decision log `999_decisions.md` |
| `records/` | Experiment logs and review reports, kept as they were written (Korean only) |
| `proto/` | The first throwaway screen prototype |
| `scripts/` | Development helpers |

Korean is the original language of the design documents. When the two differ, the Korean file is the source.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, do not open a public issue; follow
[SECURITY.md](SECURITY.md).

## License

The code is licensed under the [Apache License 2.0](LICENSE). Each package has its own `LICENSE` file. Documents and
examples are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Third-party plugins state
their own license in their manifest.
