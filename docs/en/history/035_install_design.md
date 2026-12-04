# aicommunicator design: installing and using without the repository

> English translation of [the Korean original](../../ko/history/035_install_design.md). The Korean file is the source.

- Written: 2026-11-09
- Author: Claude (Opus 5.5), install CLI session
- Basis: rawdev's instruction "Implement the AIC install method in a separate session. I am thinking of installing it with a local CLI" (2026-11-09). Fable set the skeleton of the design and handed it to this session. The decision to keep communication with the AI on MCP is in the last line of 999 section 4.1 (2026-11-09).
- Scope: the install package, the `aic` command, registering with AI chats, the bundled plugins, and the build. Publishing to npm and adding a Claude Code skill are not covered (section 11).

## 1. What changes

Today you get AIC by cloning the repository, running `npm install`, and then `npm start`, which runs the source directly. Data piles up in the repository's `data/`, and to attach it to an AI chat a person has to copy the contents of `data/mcp.json` into the chat's settings. People who are not developers, for example a writer who will use the novel plugin, find these steps hard to follow.

This design packs AIC into a single npm package. With only Node.js 22 or later, a person starts using it with the three lines below.

```bash
npm i -g aicommunicator
```

```bash
aic setup claude-desktop
```

```bash
aic open
```

rawdev chose the package name `aicommunicator` on 2026-11-09 (sections 3 and 11).

## 2. The roles of the CLI and MCP

Communication between the AI and AIC is MCP alone, as now (999 section 4.1). The CLI is not a channel the AI uses. It is a tool on the person's computer that starts the core, opens the screen, and registers the MCP server with AI chats. Even in a chat with no shell (Claude Desktop), the AI uses AIC through MCP, and the person calls `aic setup` in a shell only once at the start.

One thing is different. `aic watch` is a command the AI starts in the background (2026-11-12). An MCP server cannot call an idle AI again; only the chat that runs the AI can do that. This command only reads, and the AI's requests and answers still go only through MCP (032 section 3.5).

## 3. Package and name

The new workspace `packages/cli` is the install package. The other `@aic/*` packages are private packages that export TypeScript source as is, so they are not published to npm separately. When the install package is built, they are bundled with the core into a single JavaScript file (section 8).

The result of checking names on npm on 2026-11-09 is below.

| Name | Result |
| --- | --- |
| `aicommunicator` | Free (404) |
| `aic` | Already taken. 1.0.0, unchanged since 2022-04-11, and provides a command called `unn` |

Because an `aic` package already exists, the package name is `aicommunicator` and only the command name is `aic`. When using it directly with `npx`, write the package name, as in `npx aicommunicator start`. To keep the package from being published by mistake, `packages/cli/package.json` has `"private": true`. rawdev chose the name `aicommunicator` on 2026-11-09 (section 11). Publishing happens when rawdev says so separately, and this line is removed then.

## 4. Commands

| Command | What it does |
| --- | --- |
| `aic start` | Starts the core (storage, screen, MCP). It stops when you close the window or press Ctrl+C. With `--background` it starts in the background and returns at once |
| `aic stop` | Stops a core started in the background |
| `aic open` | Opens the screen address in the browser. If the core is not running, starts it in the background and then opens |
| `aic status` | Shows whether it is running, the address and port, the data folder, and the list of loaded plugins. `--json` gives a machine-readable form |
| `aic setup <chat>` | Registers the MCP server `aic` with an AI chat. Accepts `claude-code`, `claude-desktop`, `codex`, `gemini-cli` (section 6) |
| `aic bridge` | Connects a chat that uses only standard input and output to the core's HTTP MCP. The chat calls this command; people do not call it directly |
| `aic watch` | Prints one line and exits when a switch proposal that needs the AI's answer appears, or a human selection the AI has not read yet appears (selections since 2026-11-18). The AI starts it in the background, and it does not start the core. Accepts `--document <work id>` and `--timeout <seconds>`. Exit codes are 0 (there is a proposal to answer or a selection to read), 2 (could not pick a work), 3 (could not reach the core), 4 (time ran out or stopped) (032 section 3.5) |
| `aic export-sample <work id> --out <file>` | Exports a work's history as a plugin sample file (`aic-sample/1`) (037 section 5.2, 2026-11-18). It calls the running core's host API (`GET /api/documents/<work id>/sample`) with the human key, and if the core is not running, starts it in the background as `aic open` does. Participant names become "human" and "AI", and external connection definitions, authentication values, and secrets are not included. A command for plugin authors |

Every command accepts `--port` (default 4320) and `--data` (default is the folder in section 5). `start` also accepts `--db`, `--connections`, and `--secrets`, as `main.ts` does now.

The logic for starting and registering lives in `packages/cli/src/app.ts` as functions separate from argument parsing. These functions (`startHere`, `startDetached`, `runningCore`, `register`) do not read arguments, do not end the process, and write text only through the `log` they are given. The `aic` command (`aic.ts`) only reads arguments, calls these functions, and prints the result. This is so that a future executable or tray app can call the same functions as they are (999 section 4.1, section 12).

After starting, `start` writes `run.json` (process number, port, address, loaded plugins) in the data folder and deletes it on shutdown. `status`, `open`, `stop`, and `bridge` check whether the core is running from this file and the response of `/api/capabilities`. If a core is already running with the same data folder, `start` does not start a new one and reports that address.

## 5. Data folder

When installed, data lives under the user folder. The repository's `data/` is used only when running the source with `npm start`.

| Operating system | Default folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\aic` |
| macOS | `~/.aic` |
| Linux | `$XDG_DATA_HOME/aic`, or `~/.aic` if that variable is not set |

It can be changed with the environment variable `AIC_HOME` or with `--data`. The files in the folder are the same as now (`aic.sqlite`, `keys.json`, `mcp.json`, `connections.json`, `secrets.json`). What is added is `run.json`, the log `core.log` when started in the background, and the folder `plugins/` for plugins the person adds.

## 6. Registering with AI chats

`aic setup` puts the key in directly without showing it to the person. If `keys.json` does not exist in the data folder yet, it opens the store and creates the keys first. The setup method of each chat was confirmed with the sources below.

| Chat | Channel | How it registers | Where the key is |
| --- | --- | --- | --- |
| Claude Code | HTTP | `claude mcp add --transport http --scope user aic <address> --header "Authorization: Bearer <AI key>"`. If it already exists, `claude mcp remove` in the same scope, then add again | `mcpServers.aic` in `~/.claude.json` |
| Claude Desktop | Standard input and output | Writes `{ command, args: [..., "bridge"] }` to `mcpServers.aic` in `claude_desktop_config.json`. Other server entries and other fields are left as they are | Not in the settings file. `aic bridge` reads it from `keys.json` in the data folder |
| Codex CLI | Standard input and output | `codex mcp add aic -- <node> <aic.js> bridge` | Same as Claude Desktop |
| Gemini CLI | HTTP | `gemini mcp add --scope user --transport http --header "Authorization: Bearer <AI key>" aic <address>` | `mcpServers.aic` in `~/.gemini/settings.json` |

- The Claude Code scope is changed with `--scope`. The default is `user`, which applies to all projects.
- The Claude Desktop settings file is `%APPDATA%\Claude\claude_desktop_config.json` on Windows and `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS. Claude installed from the Microsoft Store may have the same file under `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\`, so if that file exists, it is used. There is no Claude Desktop for Linux, so it prints the settings and stops. Before writing the file, the original is kept as `claude_desktop_config.json.aic-bak`. Claude Desktop must be restarted after registering.
- The command the chat calls is written as the absolute paths of the Node executable and the installed `aic.js`, not as the name `aic`. On Windows the global install command is `aic.cmd`, and each chat handles PATH and `.cmd` differently. When called through `npx`, that path is npm's temporary store and may be deleted, so a message recommending a global install is printed with it.
- If the `claude`, `codex`, or `gemini` command cannot be found, it prints the command for the person to run and stops.
- The first two chats chosen (Claude Code and Claude Desktop) use HTTP and standard input and output respectively because of the channel each chat accepts. The Claude Desktop settings file accepts only standard input and output servers.

Sources checked:

- Claude Code: the MCP docs on code.claude.com (`claude mcp add --transport http` and `--header`, storage location per scope) and `claude mcp add --help` on this computer (2.1.319).
- Codex CLI: `codex-rs/config/src/mcp_types.rs` in the openai/codex repository (`command`, `args`, `env`, `url`, `bearer_token_env_var` of `[mcp_servers.<name>]`) and `codex mcp add --help` on this computer (0.163.0). Registering over HTTP allows the key only through an environment variable, so it is registered with standard input and output.
- Gemini CLI: `docs/tools/mcp-server.md` in the google-gemini/gemini-cli repository (`httpUrl`, `headers`, `--scope` and `--header` of `gemini mcp add`) and `gemini mcp add --help` on this computer (0.49.0).
- Claude Desktop: the file location could not be checked again this time in Anthropic's official docs. It was confirmed from several guides and the real file on this computer (`%APPDATA%\Claude\claude_desktop_config.json`, with `command`, `args`, `env` under `mcpServers`).

## 7. Plugins

The core looks at two plugin folders in order. The first is the plugins bundled in the install package (story `aic.story`, work tree `aic.plan`), and the second is `plugins/` in the data folder. In both, as now, only folders whose names start with `plugin-` and that have `manifest.json` and a build are loaded. If the same package id is in both places, the core does not start and reports why, the same as the current rule within one folder. How a person replaces an installed plugin with a new version will be decided together with the design of the plugin registry site (section 11).

The install package contains only each plugin's `manifest.json`, `dist/logic.js`, and `ui/`. When running from source, it looks at the repository's `packages/plugin-*` as now.

## 8. Build and distribution

- `npm run build` builds the plugins (`scripts/build-plugins.mjs`) and builds the install package with `packages/cli/build.mjs`. `npm pack -w packages/cli` also calls the same build first through `prepack`.
- esbuild bundles the CLI, the core, `@aic/protocol`, `@aic/plugin-sdk`, and `@aic/link-protocol` into one `dist/aic.js`. On the installed side it runs on Node 22.13 or later without tsx.
- Four are kept as dependencies instead of being bundled: `better-sqlite3` (native module), `quickjs-emscripten` (reads wasm files from its own folder), `@modelcontextprotocol/sdk`, and `zod`. Their versions match the core's `package.json`.
- `better-sqlite3` 13 ships builds for x64 and arm64 on Windows, macOS, and Linux (glibc and musl) inside the package and has no install script. So no C++ build tools are needed to install. On environments outside these eight (32-bit, FreeBSD, and so on), it installs but fails at startup.
- Files included in the package: `dist/aic.js`, `dist/host-ui/` (host screen), `dist/plugins/plugin-*/` (section 7), `schema/` (the JSON Schema of the external connection tools, because `@aic/link-protocol` reads `../schema/` relative to the location of the bundled file), `README.md`, `LICENSE`.

## 9. What changed in the core

- `packages/core/src/start.ts` was added, and the startup work that `main.ts` did was moved into the function `startCore()`. `main.ts` reads arguments, calls this function, and prints the same text. The defaults when running from source (the repository's `data/`, `plugin-*` under `packages/`) and the output are unchanged.
- `startCoreServer` accepts an optional field `hostUiDir`. If left out, the current path is used.
- The core session was told about these two changes first.

## 10. Tests and what was checked

### 10.1 Tests in `npm test`

These are the ten in `packages/cli/src/cli.test.ts`.

1. The default data folder comes out as in section 5 depending on the operating system, `AIC_HOME`, and `XDG_DATA_HOME`.
2. When merging the Claude Desktop settings, other servers and other fields are left as they are, and only `aic` is added or changed. It reads an empty file and a file with a BOM, and rejects a file that is not JSON or whose `mcpServers` is not an object.
3. `setup claude-desktop` writes `{ command, args: [..., "bridge"] }` to the real file, keeps the original as `.aic-bak`, does not put in the key, still has one entry after being called twice, and does not fix a broken file.
4. The location of the Claude Desktop settings file (macOS, normal Windows install, Microsoft Store install, and print only on Linux).
5. `setup claude-code` removes in the same scope and then adds with the HTTP address and the key header. On failure it reports why, and if `claude` is missing it prints the command and stops.
6. `setup codex` adds `aic bridge` as a standard input and output server, and if `codex` is missing it prints TOML.
7. `setup gemini-cli` adds over HTTP in the user scope, and if `gemini` is missing it prints JSON.
8. Of the two plugin folders, a missing folder is skipped, and if the same id is in both folders it does not start.
9. With `aic` run from source, it runs in order: `start --background`, `status --json` (two plugins), `create_document` and `describe_document` through `aic bridge` launched by a standard input and output MCP client, `start` when already running, and `stop`.

10. Without argument parsing, it starts through the `app.ts` function (`startHere`), finds the running core (`runningCore`), registers with Claude Desktop and Claude Code using the running core's port (`register`), and stops. Registering also works with a data folder that has no keys yet.

The parts that call chat commands (`claude`, `codex`, `gemini`) are replaced with fakes in the tests, and only the arguments are checked. The person's settings files are not touched.

The seven in `packages/cli/src/watch.test.ts` test `aic watch` (2026-11-12). They check the conditions for picking a proposal to wake on, the shape of the printed line, the shape of the one-line command told to the AI, that on a real core it exits for a human's proposal and does not exit for a proposal the AI rejected or one the AI started, an unreachable address, that the MCP instructions include "watching switches", and `aic watch --timeout 1` run from source.

### 10.2 What was checked by hand

Checked on 2026-11-09 with Windows 11, Node 22.15.0, npm 10.9.2.

- **Install package (completion criterion A).** After `npm run build`, `aicommunicator-0.1.0.tgz` (about 228KB, 23 files) made with `npm pack ./packages/cli/dist` was installed into a temporary folder with `npm i -g --prefix <temporary folder>`. 105 dependencies were installed in 5 seconds and there was no C++ build. When started from a folder outside the repository with `aic start --background --port 4392 --data <temporary data>`, `aic status` showed `aic.plan 0.1.0 (작업 트리), aic.story 0.3.0 (스토리 목록)`. The screens (`/`, `/host.js`, the story plugin screen) all answered 200, and the host screen drew without errors in the browser.
- **Claude Code (completion criterion B).** In a temporary project folder, after registering with the installed `aic setup claude-code --scope local`, `claude mcp get aic` showed it as connected. `claude -p` (Claude Code 2.1.319) was told to create a work with `create_document` and then call `describe_document`, and only those two tools were allowed. The answer was "The package ids in availablePlugins are aic.plan and aic.story, and instances are 0 for aic.plan and 1 for aic.story (p1)", and the core's work list had the "설치 시험" (install test) work the AI made. After checking, the registration was removed with `claude mcp remove aic -s local`.
- **Claude Desktop (completion criterion C).** The installed `aic setup claude-desktop --config <file>` was called on a temporary settings file with one other server and other fields. The other entries were unchanged, and the `aic` entry was the Node executable and the installed `bin/aic.js`, `bridge`, `--port`, `--data`. When that entry's command was launched by a standard input and output MCP client, 20 tools appeared and `describe_document` answered without errors. After stopping the core with `aic stop` and doing the same, `aic bridge` started the core in the background and gave the same answer.
- **`aic watch` (2026-11-12, Code tab of the Claude desktop app).** The command shown in the MCP instructions of a core run from source (port 4391, temporary data folder) was started as is in the background, and the AI's turn was ended. 45 seconds later, when `POST /api/documents/doc-1/switch` was sent with the human key, the command printed one line "switch proposal sw1 is waiting for the AI's confirmation" and exited with code 0, and the chat called the AI again without any human input. Calling it from the install package, running that line as is in PowerShell, and reconnecting when the core stops and starts again were not checked.

### 10.3 What could not be checked

- Restarting and using it in the real Claude Desktop app was not done. To avoid changing the person's real settings file, it was checked only with a temporary file.
- Actually registering with Codex and Gemini CLI was not done, because it would change the person's settings files. The arguments were checked only in tests.
- It was not run on macOS or Linux.
- `npm run typecheck` reports errors in `tests/conformance/link-update.test.ts`, which another session is editing. There are no errors in the files added or changed this time.

## 11. What rawdev decided

The six items in this section were asked of rawdev after implementation, and rawdev decided all of them as recommended on 2026-11-09 (999 section 4.1).

1. **The public package name is `aicommunicator` and the command name is `aic`.** `aic` on npm is already used by another package (section 3). Publishing happens when rawdev says so separately, and `"private": true` is removed then.
2. **Adding a Claude Code skill at install time is postponed.** For "MCP and skills are also supported locally" in 999 (2026-11-09), having `aic setup claude-code` put a skill (for example, how to use AIC) into `~/.claude/skills/` was not built this time.
3. **The key is not put into the settings files for Claude Desktop and Codex.** `aic bridge` reads the key from `keys.json` in the data folder, and if the `AIC_KEY` environment variable is given, it uses that first. It is a command run by the same person on the same computer, so it can read the file; the key is not copied once more into a settings file; and the settings do not need to change when the key is recreated. The first skeleton put the key into the settings file as an environment variable.
4. **`aic bridge` starts the core in the background if it is not running.** A writer with no shell cannot call `aic start` every time. That core stays even after Claude Desktop is closed and is stopped with `aic stop`. A way to start the core automatically when the computer starts (Windows Task Scheduler, macOS launchd) was not built.
5. **`aic stop` ends the process as now.** On Windows it ends without a cleanup step, so SQLite does not lose data thanks to its write mode (WAL), but an external connection run in progress becomes "result unknown" at the next start. An HTTP entry that accepts a request to shut down with cleanup is handed over as core-side work.
6. **How people install more plugins will be decided together with the design of the plugin registry site (034 section 6).** For now, the only way is to copy a built folder into `plugins/` in the data folder.

## 12. Later work

- **Executable distribution.** An installer and a tray app for people who do not know Node.js (writers) will be made after the npm package (999 section 4.1, 2026-11-09). A Node single executable or a tray app shell can call `startHere` and `register` in `app.ts` as they are. At that point we must decide how to keep the native module of `better-sqlite3`, the wasm files of `quickjs-emscripten`, and the host screen and plugin files together with the executable.

## 13. Using two computers in turn (sync folder, rawdev 2026-11-15)

**Removed on 2026-11-25 (032 section 35.5, rawdev "let's delete the sync folder", "let's have users share it themselves").** The code and tests were deleted, and what follows is a past record. Now a person moves the files made by exporting one work or exporting the whole store by hand.

This is the method rawdev chose to work on the same work in turn on a desktop and a laptop. After comparing R2 and Google Drive, Google Drive, which was already in use, was chosen.

1. **The DB always runs in this computer's data folder.** It is not used directly in the sync folder (for example `D:\sync\aic`). Google Drive can upload SQLite's main file and WAL file separately at different times, so you can receive files that do not match. If two computers use it at once, it creates conflict copies and one side's work disappears. G: on this computer is a virtual drive, so SQLite locking is also hard to trust.
2. **What goes in the sync folder.** `aic.sqlite` (a single file made by SQLite backup, no WAL), `state.json` (content fingerprint, file sha256, size, the computer that uploaded and when, a human-readable version), `keys.json`, `active.json` (the running computer and its last heartbeat, when it stopped), and `daily/aic-date.sqlite` (the last one of each day, 30 of them). Keys are stored in the DB as hashes, so the keys.json that matches the DB must be moved with it. Files are written fully under a different name and then renamed, and the file is written first and the fingerprint last.
3. **At startup (before opening the store).**
   - If the sync folder does not exist, it does not start (so it does not work with old data when Google Drive is off).
   - If another computer is recorded as running and its last heartbeat is within 15 minutes, it does not start. If that computer has surely stopped, use `--sync-force`.
   - Compared with the last matched fingerprint (`data/sync-state.json`), if only the sync folder changed, it imports. Before importing, it keeps this computer's DB and keys in `data/backups/<time>-before-restore/` (10 of them).
   - If the sha256 of the file in the sync folder differs from state.json, it treats the sync as unfinished and does not import. It also checks the content fingerprint of the imported file again.
   - If only this computer changed, it starts as is and uploads on the first upload.
   - If both sides changed, it does not start. Choose with `--sync-take remote` (the sync folder's copy; this computer's copy stays in data/backups) or `--sync-take local` (overwrite with this computer's copy; the overwritten one stays in daily).
4. **While running and at shutdown.** Once right after start, and every 5 minutes after that, it uploads if something changed (if the file size and time are unchanged, it does not read). When stopped with Ctrl+C, closing the window (SIGHUP, SIGBREAK), or SIGTERM, it closes the store, uploads once more, and records that it stopped. While running, if the sync folder's copy was changed by another computer, it does not overwrite and reports it.
5. **Content fingerprint.** A sha256 over every row of every table. Even if the file bytes (page layout, journal mode) differ, it is the same if the content is the same. The human-readable version is the last revision of each work and the first 12 characters of the fingerprint, like `doc-2 h161, story-1 h8 / fp 3f2a9c01b7de`.
6. **Checking the version with AiAkiv.** The core does not hold an AiAkiv key. When switching computers, the development session (Claude) saves the version from `scripts/sync-status.mjs --json` to AiAkiv, and the session on the other computer compares that version with the sync folder and the version of the imported DB. If all three are the same, the Google Drive sync is done.
7. **Where it is set.** The sync folder is looked up in this order: the `--sync` argument, the environment variable `AIC_SYNC_DIR`, and `{"dir": ...}` in `data/sync.json`. If none of the three exists, it does not sync (the same as before). It is not used when `--db` is given. sync.json is kept separately on each computer.
8. **Start commands.** `scripts/server.ps1` (core, `-Take`, `-Force`), `scripts/novel-ai.ps1` (work AI, `-Document`, `-Title`), and `scripts/sync-status.mjs` (compare versions). All compute paths from the repository's location, so they can be placed at any path on the laptop. The ps1 files have a BOM so that Korean text does not break even in Windows PowerShell 5.1. If the repository path contains a space, the allow rule of the watch command does not match and novel-ai.ps1 stops.
9. **Checks.** The 9 tests in `tests/storage/folder-sync.test.ts` imitate two computers with two data folders and check the rules above (including starting and stopping a real core and entering the screen with the imported DB and keys). It was confirmed that removing each of these makes a test fail: the running computer check, unfinished sync, both sides changed, overwrite prevention, key import, the copy before import, and the stopped mark.
10. **Install package.** `aic start` (app.ts) does not pass the sync options yet. Only `main.ts`, which runs from source, and the scripts above use them.

## 14. Announcing new versions at startup (rawdev 2026-12-01)

rawdev's request: "Can aic check for updates when it starts?", and for where to announce and plugins, "put in both". So it announces both in the terminal and on the screen, and checks both the install package and plugins.

1. **What it checks.**
   - For the install package `aicommunicator`, it reads the latest version number on npm (`version` of `https://registry.npmjs.org/aicommunicator/latest`).
   - For plugins, it reads the latest version of the installed plugins from the site (the one `aic plugin list` uses). It looks only at plugins received from the site. Plugins in the install package change together when the install package gets a new version, so they are not announced separately.
2. **When.** It checks when `aic start` starts the core and when a running core first comes up. The result is kept in `update-check.json` in the data folder, and until one day (24 hours) has passed, it uses that without asking again. A single check is skipped if it does not finish within 2 seconds, and even if the check fails, startup is not delayed or stopped.
3. **The person installs.** It only announces and does not download or replace anything. If the core replaced itself while running, work could be interrupted.
4. **Terminal.** `aic start` writes one line each before the startup guidance. If there is a new install package, it writes the current version, the new version, and, in this order, stop with `aic stop`, run the install command (`npm i -g aicommunicator`), and start again with `aic start`. On Windows, a running core cannot delete or overwrite the native files it has loaded, so installing while it runs may fail (item 22, rawdev changed the order on 2026-12-01). If there is a new plugin, it writes the plugin id and both versions and points to `aic plugin update`. It writes the same lines when it is already running (`Already running`).
5. **Screen.** A small one-line notice appears at the top of the host screen (install package, number of new plugins). Clicking it opens a short explanation where you can copy the commands. After pressing [Close], it is not shown again for that version (browser localStorage; it appears again when a newer version comes out). The core gives the last check result through `GET /api/updates`, which only the human key can read. It is not shown to the AI.
6. **What is sent.** To npm, only the package name. To the site, only what `aic plugin list` sends now. Users, works, and keys are not sent.
7. **Turning it off.** If the environment variable `AIC_NO_UPDATE_CHECK=1` is set, it does not check. Tests turn this on, or use a fake address (`AIC_UPDATE_REGISTRY`).
8. **Development repository.** A core running from source (not the install package) skips the install package check if it cannot know its version.

**What was decided during implementation (2026-12-01, before commit).** During implementation rawdev mentioned a question-and-answer approach (ask yes/no and then install), then reverted with "just notify". So, as in items 3 and 4 above, it only announces, and AIC does not run `npm` or `aic plugin update`.

9. **The shared module lives in the core.** `checkUpdates({ dataDir, currentVersion, plugins, now, fetch })` in `packages/core/src/registry/updates.ts` is called by both the running core (`UpdateNotice` in `start.ts`) and `aic start` (`checkStartUpdates` in `packages/cli/src/app.ts`), and they use a single `update-check.json` in the data folder. This is because `main.ts`, which runs from source, also goes through the same `startCore`, the `GET /api/updates` that the screen reads is in the core, and the `aic` command already uses the core's registry site module.
10. **`aic start` checks before starting the core.** If a core is already running, it compares the version and plugins written in that core's `run.json`. Otherwise it compares this `aic`'s version and the plugins that would load on start (`plannedPlugins`, those in the data folder for which the install package has no same or higher version). `--background` starts the core after the check is done. A core started in the background is a different process, so the check must finish first for that core not to ask the same thing again. When starting in the foreground, the check and the core start run together, and checks within the same process run one at a time per data folder, so the core's check reads the file `aic start` wrote. So startup is delayed only with `--background`, once a day, at most 2 seconds.
11. **The file keeps only the latest versions.** It is `{ npm: { registry, checkedAt, latest }, site: { registry, checkedAt, latest: { <plugin id>: <version or null> } } }`. The current version is not written; it is compared on every read. So when the person installs a new version, the notice disappears without waiting a day. It asks again when a day (24 hours) has passed since it was read, when the address it read from is different (`AIC_UPDATE_REGISTRY` or another registry site), or when a plugin to compare is not in the file (newly installed). If the clock went backward and the read is recorded as in the future, it is treated as stale and asked again.
12. **When it cannot read.** The npm and site requests are sent together, and each request gives up after 2 seconds (`UPDATE_TIMEOUT_MS`). If it cannot read, it does not change the file, uses the last read result as is, and does not tell the person. This is so a computer without internet access does not get a warning at every start. Such a computer asks again at every start, but an unreachable request usually fails at once and takes at most 2 seconds. `checkUpdates` does not throw.
13. **Plugins compared.** Of the loaded plugins, only those the person installed (`origin` is `installed`), whose install record has the site address (`registry`) and `direct: true`, and whose recorded version equals the loaded version are compared. Those in the install package, folders put in by hand, and those installed from a file are left out. Plugins that came in as dependencies are also left out. `aic plugin update` changes only what the person installed directly, and dependencies change along within their range, so announcing them would leave a notice that the command does not clear. The site asked is the same registry site as `aic plugin list` (`registryUrl`), and the latest version is the `latest` the site gives, as in `aic plugin list`. A plugin not on the site (`not_found`) is not announced and is not treated as a failure.
14. **What is sent.** To npm, one `GET <npm address>/aicommunicator/latest`. To the site, one `GET /api/plugins/<id>` per plugin to compare. `aic plugin list` also does not attach a key to this request, so even if there is a key logged in to the site, it is not attached. If there are no plugins to compare it does not ask the site, and if the install package version is unknown it does not ask npm.
15. **Comparing versions.** It uses `compareVersions` in the repository (`packages/manifest/src/version.ts`, semver). 0.10.0 is higher than 0.9.0, and a preview version is lower than the release version with the same numbers. A received value that is not shaped like a version is not used.
16. **Turning it off.** It is off if `AIC_NO_UPDATE_CHECK` is not empty and not `0`. `aic start --no-update-check` also turns it off, and this option is also passed to a core started in the background (this option was removed on 2026-12-04, item 26). When off, it does not ask, does not read or write the file, and no notice appears on the screen. `AIC_UPDATE_REGISTRY` changes the npm address (an empty value is treated as not given).
17. **Terminal lines.** When starting in the foreground, with `--background`, and with `Already running`, they are written after the `Screen:` line and before the startup guidance. The core does not write the same lines to its log, because when started in the foreground the same lines would appear twice.

    ```text
    Update available: aicommunicator 0.4.0 (you have 0.3.17). To install it, run aic stop, then npm i -g aicommunicator, then aic start.
    Update available: plugin rawdev.tree 9.0.0 (you have 0.2.5).
    To update the plugins, run aic plugin update.
    ```

18. **Screen.** It is shown in the single line `#updateLine` right below the store notice, like "새 버전이 있습니다: aicommunicator 0.4.0, 플러그인 1개" (New version available: aicommunicator 0.4.0, 1 plugin). Clicking it opens the four command lines (`aic stop`, `npm i -g aicommunicator`, `aic start`, `aic plugin update`) in this order, each with its own [Copy], plus an explanation that you stop first because installation fails if the running AIC holds the files to be installed. There is no button that installs. [Close] stores the shown versions (things like `aicommunicator@0.4.0`, `rawdev.tree@9.0.0`) in this browser's localStorage `aic-updates-closed`, keeping up to 200. If every version to show has been closed, nothing is shown, and if even one is new, all are shown again. Even if localStorage cannot be read or written, it closes on that screen. The screen reads `GET /api/updates` each time it connects the notice connection (on first open and when the core restarts). The English text is in `lang-en.js`.
19. **`GET /api/updates`.** Accepts only the human key; an AI key gets 403. If the check after startup is still running, it waits until it ends before answering. The answer is compared again from the file on every read, so if `aic start` writes a new file next to a running core, the next read follows it. The shape is `{ ok, off, checkedAt, package: { current, latest } or null, plugins: [{ id, current, latest, title }] }`, and the reason a read failed is not included.
20. **Keeping tests from reaching npm.** `npm test` reads `tests/test-env.mjs` first and runs with `AIC_NO_UPDATE_CHECK=1` (`test` in `package.json`). The test process and any `aic` started under it inherit this value. Right now no test starts the core in the install package shape, so npm would not be reached even without turning it off, but it is turned off everywhere so that tests with plugins received from the site do not send extra requests to the fake site. Tests that check the new version check clear that value or pass a separate `env`.
21. **Tests and what was checked.**
    - 11 in `packages/core/src/registry/updates.test.ts`: the shape of requests sent and of the file; not asking again within a day and asking again after a day; asking only the site again when a plugin was newly installed; the 2-second limit (actually waits 2 seconds); using the last result when unreachable or when the answer is wrong; the environment variable that turns it off; semver comparison; leaving out what is in the install package, dependencies, and what was put in by hand; not asking npm when the version is unknown; the plugins guessed before starting; running one at a time; and `UpdateNotice`.
    - 2 in `tests/e2e/updates.test.ts`: `GET /api/updates` of a core started with a fake npm (`AIC_UPDATE_REGISTRY`) and a fake registry site (the human key gets the result, an AI key gets 403); asking the site only about `rawdev.tree` and without a key; not asking on restart; the notice disappearing after installing a new version; `updateCheck: false` and `AIC_NO_UPDATE_CHECK=1`; and a core that does not know its version.
    - 2 in `packages/cli/src/updates.test.ts`: `aic start --background` run from source writes the plugin line after `Screen:` and before the startup guidance, `Already running` writes the same line, and with `--no-update-check` it does not; `--no-update-check` is also passed to the core started in the background. The npm line of `checkStartUpdates` called with an install package shaped Layout, and the version of the running core.
    - It was confirmed that the tests above really guard the code by breaking one spot at a time. Removing the one-day check made 3 fail, removing the `origin` check or the `direct` check made 1 fail, ignoring the environment variable that turns it off made 1 fail, changing the comparison to "notify if different" made 1 fail, removing the 2-second limit on the npm request made 1 fail, and removing the line for `Already running` made 1 CLI test fail. All were reverted after checking.
    - `npm test`: of 1572 tests, 1570 passed, 0 failed, 2 skipped. `npx tsc -p . --noEmit` left only errors at lines 471 and 474 of `packages/plugin-plan/src/screen.test.ts`, which are unrelated to this work.
    - `tests/browser/updates.check.mts` (headless Edge, port 4491, outside `npm test`): the one-line notice at the top, clicking it shows the four command lines and [Copy], no install button, not shown again after [Close] and reopening, shown again when a newer version comes out, the English screen, a narrow 375px window, and no script errors. All 7 steps passed.
    - By hand: with a temporary data folder, port 4492, and a fake registry site, `aic start --background` from source, `aic start` when already running, `--no-update-check`, and `aic stop` were called in order. The plugin line in item 17 above appeared, and only one `GET /api/plugins/rawdev.tree` went to the site.
22. **What was not done and what could not be checked.**
    - The real npm (`registry.npmjs.org`) and the real registry site were not asked. Everything was run only with fake addresses.
    - Starting `aic start` from an install package built with `build.mjs` and seeing the npm line was not done. `aic` run from source does not know its version, so the npm line was checked by calling the function with an install package shaped Layout.
    - On Windows, running `npm i -g aicommunicator` while the core is running may fail, so the order of the guidance was changed to `aic stop`, `npm i -g aicommunicator`, `aic start` (rawdev 2026-12-01). On this computer, when one process kept the native file of `better-sqlite3` loaded and another process tested, renaming the folder worked, but deleting that file failed with EPERM and overwriting it failed with EBUSY. The places changed are item 4, `updateLines`, the screen text and command order, `lang-en.js`, and `packages/cli/README.md`. What npm actually does when installing while running was not tried, to avoid touching the global install. We assumed that `aic bridge` launched by a chat such as Claude Desktop does not open the store and so does not load that file, but this was not actually checked.
    - A running core checks only once after it starts. The screen of a core left running for days shows the result from that time, and calling `aic start` again (`Already running`) writes the file anew and the screen follows. (Changed on 2026-12-04, item 26.)
    - The case where the newly installed `aic` and the running core have different versions (installed but not restarted) is not announced separately. `Already running` compares with the running core's version, so the new version line and the `aic stop`, `aic start` guidance appear as they are.
    - If an old core with no `origin` in `run.json` is running, the plugin line does not appear with `Already running`.
23. **The AI announces it at start (rawdev 2026-12-03).** rawdev wanted the notice to appear by itself when they tell the AI "aic 시작해" (start AIC). So the answer of `start_work` carries `updates: { package?, plugins, lines }`. `lines` is the same as the terminal lines (item 17) and carries the install commands. If the check after startup is still running, it waits at most 2 seconds (`START_UPDATE_WAIT_MS`). When there is nothing new, the check is off, it could not read, or it did not end within 2 seconds, the field is left out, and `start_work` never fails because of the check. Keys, paths, and the reasons it could not read are not sent. The GUIDE's "When you start" and the `start_work` description tell the AI: when `updates` is there, tell the person once, in one or two sentences, which new version is available and the command in `lines`; do not install it or run the command yourself; then continue as usual. The screen's one-line notice and the `aic start` lines stay as they are. 5 tests were added to `tests/e2e/updates.test.ts`. (On 2026-12-04 this changed: it asks again if the last read is more than an hour old, and if that does not end within 2 seconds it carries the last result in the file. Item 26.)
24. **The X-AIC-Client header on bundle downloads (rawdev 2026-12-03, aicommunicator 1.2.0).** Apart from the new version check, only while the person has turned usage stats on, on the screen, a plugin bundle download carries one header, `X-AIC-Client: aic=1.2.0; os=win32; ai=claude-code; via=install`. Usage stats are off by default, and the button that turns them on is built on the screen separately. The meaning of the fields, how `ai` is chosen and the values of `via` are in [registry.md](../design/registry.md) section 6. Whether stats are on is read from `usage-stats.json` in the data folder being `{ "on": true }` (`usageStatsOn`, `packages/core/src/registry/usage-stats.ts`). The environment variable `AIC_NO_STATS`, when not empty and not `0`, turns it off whatever the file says, like `AIC_NO_UPDATE_CHECK`. Keys, user names, work ids, paths and the computer name are never sent. The tests are the 6 in `packages/cli/src/client-header.test.ts`.
25. **Turning on usage stats, and the usage report (rawdev 2026-12-03, aicommunicator 1.2.0).** rawdev wanted to know which plugins people actually use, not only downloads. So the host screen's top bar has a [Send usage stats] icon button, and only while the person has turned it on, the core sends a usage report to the registry site once a day. The detailed rules are in [registry.md](../design/registry.md) section 6.
    - **Off by default.** It is turned on only by the person's click on the screen. While it is off, the button shows the next report, exactly the JSON that will be sent, with [Send] and [Cancel], and it is turned on only by [Send]. While it is on, it shows the last report sent (when, and its JSON), the next report, and [Turn off]. Turning off is one press of [Turn off]. Reading and turning on and off go through `GET` and `POST /api/usage-stats`, which accept only the person key; the AI key gets 403. There is no MCP tool, command option or environment variable that turns it on.
    - **The notice on the first screen (rawdev 2026-12-03, asked to show the page with stats off at first start, with a note that turning it on helps maintenance, showing it again at the next start if not turned on, and a do-not-show-again button).** While stats are off, the first screen opened after the core starts shows a thin band under the top bar. It is not a dialog that hides the work, so it does not block what the person came to do. The band has an off switch shape, a note that turning it on helps maintain and improve AIC and its plugins, what is and is not sent, and [Turn on], [Later] and [Do not show again]. [Turn on] only opens the same dialog as the top bar button, so stats are turned on only after seeing the JSON and pressing [Send]. [Later] and [Turn on] close it only while that core runs (reloading the page does not bring it back), and it shows again the next time the core starts. When the core restarts in the same process after a plugin install, the closed state carries over (`StartOptions.usagePrompt`; `main.ts` and `aic start` make one per process). [Do not show again] writes `"dontAsk": true` to `usage-stats.json`. It also does not show while stats are on, or after they were turned on and then off, because the person has already decided.
    - **Where opens are added.** When `GET /api/documents/<id>/screen`, which the person's screen reads before loading a plugin screen, is called with the person key (`server.ts`): opening a work, moving to another screen for editing, and [View]. Reads with the AI key, external connection screens and screens blocked by a notice are not added. The plugin screen file (`/plugin/<id>/ui/index.html`) is served without a key, so opens are not added there.
    - **Which plugins.** Only `aic.` plugins in the install package and plugins installed from the same site the report goes to, at the installed version (`countsPlugin`). Plugins put in by hand, installed from a file, or from another site are not counted, because their ids can be names never made public. AI app names are the `clientInfo.name` of the chats that connected or called over MCP that day, cleaned by the same rule as the header, up to 10.
    - **Sending.** The report is `{ day, aic, os, ai, plugins: [{ id, version, opens }] }`, sent with `POST <registry site>/api/usage` with no key and no cookie. The core looks when it starts and every hour while it runs, and if 24 hours have passed since the last send, it sends only finished UTC days. A failed send is kept and tried next time; days the site refuses (400, 413, 422) and days older than 7 days are dropped. Each request gives up after 5 seconds, and sending never makes the core wait to start or throws. A core started from source does not know its version, so it leaves out `aic`.
    - **The file.** `usage-stats.json` in the data folder holds `on`, `onAt`, `dontAsk`, the days not sent yet (`pending`, with the site address they were collected for) and the last report sent (`lastSent`). The screen shows its path. The header of item 24 reads `on` in the same file.
    - **Forcing it off.** With `AIC_NO_STATS` not empty and not `0`, there is no collecting, no sending, no header and no first screen notice, and the screen cannot turn it on.
    - **Tests.** 11 in `packages/core/src/registry/usage-stats.test.ts` (which plugins, finished days only, once a day, failures and refusals, 7 days, another site, limits, the environment variable, the shape of the request, the first screen notice) and 6 in `tests/e2e/usage-stats.test.ts` (person key and AI key on a running core, off by default, counting only while on, the report fields, sending only finished days to a fake site, sending again after a failure, the first screen notice across restarts, `AIC_NO_STATS`, and the header following the switch).
26. **Checking again in a long-running core and at start_work, and removing `--no-update-check` (rawdev 2026-12-04).** On another computer, rawdev told the AI "aic 시작해" (start AIC) with an aicommunicator 1.3.1 core, and it did not mention 1.4.0 and 1.4.1, published that day. A core started at boot checked only once after it started (item 22), and `checkUpdates` did not ask again until a day had passed since the last read.
    - **start_work.** It asks again for each source last read more than an hour ago (`START_RECHECK_MS`, `packages/core/src/mcp/mcp.ts`). Only for this call, `checkUpdates` gets `maxAgeMs` of one hour instead of the one-day rule. The 2 second limit per request and never throwing stay the same. If the check does not end within 2 seconds (`START_UPDATE_WAIT_MS`), the answer carries the last result in the file. In item 23 the field was left out in that case; this was changed so that asking again never hides a new version that was already known. The unfinished check keeps running in the background and fills the file, and the next `start_work` uses it. A failed check does not change the file, so a computer that cannot reach the internet asks again at every `start_work`. An unreachable request usually fails at once.
    - **A core left running.** `UpdateNotice.view` (the screen's `GET /api/updates`, and `start_work`) starts a new check in the background when what the last check reported is more than a day old. That time is the read time written in the file when the check used the file without asking, and the time the check ended when it asked and failed. So a core that started with a 23-hour-old file asks again an hour later, and on a computer that cannot reach the internet it waits a day instead of asking each time the screen opens.
    - **One at a time.** If the running check uses the same or a shorter limit, callers wait for it together. If `start_work` comes while the check after startup (one-day limit) is running, a one-hour check runs right after it and reads the file the first one wrote. Two `start_work` calls at the same time ask npm and the site only once each.
    - **Removing `--no-update-check`.** The person can no longer turn the new version check off. So that old start commands (for example a start-at-boot entry on another computer) keep working, `aic start` still accepts the option but ignores it: it prints one line, "The --no-update-check option was removed; AIC checks for new versions.", and checks as usual. The option is not passed to a core started in the background. The help text, `StartExtra.noUpdateCheck`, `StartOptions.updateCheck` and `enabled` of `UpdateNotice` were removed. The environment variable `AIC_NO_UPDATE_CHECK` stays so that tests do not reach npm (item 20), and is not written in text for people (README, install-and-cli.md, help).
    - **Tests.** 5 were added to `packages/core/src/registry/updates.test.ts` (the one-hour limit, `start_work` asking again with a 2-hour-old file and not with a 10-minute-old one, a running core checking again each day, two `start_work` calls at once, the file's result when the check does not end within 2 seconds) and 3 to `tests/e2e/updates.test.ts` (a 2-hour-old file and 1.4.1 on npm, a 10-minute-old file, two `start_work` calls at once). The test that covered `--no-update-check` (`packages/cli/src/updates.test.ts`) now checks that the option is accepted, prints the line, checks as usual, and does not appear in `core.log` of a core started in the background.
