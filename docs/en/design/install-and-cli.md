# Installation and the aic command

> English translation of [the Korean original](../../ko/design/install-and-cli.md). The Korean file is the source.

AIC is installed as a single npm package, `aicommunicator`, and its `aic` command starts and stops the core and registers the connection with AI chat apps. The person runs `aic setup` once at the start to register the AI chat apps they use, and after that starts work from the AI chat app. When the chat app starts, the core starts on its own in the background, and when the AI calls `start_work`, the screen opens. Communication between the AI and AIC is always MCP, and the `aic` command is a tool for handling the core on the person's computer. This document describes the shape of the install package, the `aic` command, chat app registration and the order in which the core starts, and new version notices. The usage guide for people is `packages/cli/README.md`, written in English.

## 1. The install package

- **Name.** The public package name is `aicommunicator` and the command name is `aic`, because the npm name `aic` is already used by another package. When using it directly with `npx`, write the package name, as in `npx aicommunicator start` ([035 sections 3 and 11](../history/035_install_design.md)).
- **Installation.** With Node.js 22.13 or later, it is one line: `npm i -g aicommunicator`. There is no need to download the repository. A public npm package was chosen first because it is the cheapest way to distribute to computers that have Node.js. An installer and a tray app for people who do not know Node.js will be made later. To make that easy, the start and registration logic is kept in functions separate from command parsing (`startHere`, `startDetached`, `runningCore`, `register` in `packages/cli/src/app.ts`) so they can be wrapped as they are ([999 section 4.1](../history/999_decisions.md)).
- **How it is bundled.** `npm run build` builds the plugins, and `packages/cli/build.mjs` makes the install package in `packages/cli/dist`. esbuild bundles the CLI, the core, `@aic/protocol`, `@aic/plugin-sdk` and `@aic/link-protocol` into one `bin/aic.js`, so it runs without tsx where it is installed. The repository's `@aic/*` packages are private packages that export TypeScript source as is, so they are not published to npm separately.
- **Dependencies that are not bundled.** `better-sqlite3`, `pg`, `@resvg/resvg-js`, `quickjs-emscripten`, `@modelcontextprotocol/sdk`, `zod` and `ws` are kept as dependencies, because they are native modules or read files in their own folder (wasm). `better-sqlite3` keeps x64 and arm64 builds for Windows, macOS and Linux (glibc and musl) inside the package, so no C++ build tools are needed when installing. In environments outside these eight, installation works but starting fails.
- **MySQL and SQL Server drivers.** Keeping them as dependencies would add 66MB to the install size, so each is bundled into one file, `drivers/mysql2.cjs` and `drivers/mssql.cjs`. Because of that, Azure login for SQL Server is left out and only SQL login works ([999 section 3.3](../history/999_decisions.md), [032 section 45](../history/032_common_protocol_detail_design.md)).
- **What is included.** `bin/aic.js`, the host screen (`host-ui/`), plugins (`plugins/plugin-*/`), the JSON Schema of the external connection tools (`schema/`), drivers, `README.md` and `LICENSE`. All plugins among the repository's `packages/plugin-*` that have a manifest and a build are included, and for each plugin only the manifest, built logic, `ui/`, `LICENSE`, manual and example files are packed. The `aic.` plugins made by rawdev are included here ([999 section 4.2](../history/999_decisions.md)).
- **Publishing.** `packages/cli/package.json` has `"private": true` so it is not published by mistake, and rawdev publishes it with `npm publish` from `packages/cli/dist`.
- **The official MCP Registry.** `packages/cli/server.json` is published to [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io). The command in it is `npx aicommunicator bridge`. The bridge starts the core if it is not running, so nothing has to be installed or started first. `build.mjs` puts the name from this file into `mcpName` of the install package (the registry uses it to check who owns the npm package) and stops if the version differs from `packages/cli/package.json`. So when the version goes up, both places in `server.json` (`version` and `packages[0].version`) go up with it. The registry does not follow new npm versions by itself, so after the npm publish is done, rawdev runs `mcp-publisher publish` in `packages/cli`.

## 2. The roles of the CLI and MCP

Communication between the AI and AIC is MCP only. The CLI is not a channel for the AI. It is a tool on the person's computer for starting the core, opening the screen, and registering the MCP server with AI chat apps. MCP was chosen because it must work in AI chat apps without a shell (Claude Desktop), the core was already built on MCP, and the problem of large tool descriptions is solved by moving guide text out of tool descriptions, not by changing the channel ([999 section 4.1](../history/999_decisions.md)).

The one exception is `aic watch`. An MCP server cannot call an idle AI again, and only the chat app that runs the AI can do that. So the AI keeps this command running in the background, and when the command ends, the chat app calls the AI again. This command only reads, and the AI's requests and answers still go only through MCP (section 6).

## 3. Data folder and port

| Operating system | Default folder |
| --- | --- |
| Windows | `%USERPROFILE%\.aic`. If that folder does not exist and the old default folder `%LOCALAPPDATA%\aic` already does, the old folder is used as it is (section 3.1) |
| macOS | `~/.aic` |
| Linux | `$XDG_DATA_HOME/aic`, or `~/.aic` if that variable is not set |

Change it with the environment variable `AIC_HOME` or `--data`. When starting from source (`npm start`, `packages/core/src/main.ts`), the repository's `data/` is used. The default port is 4320, changed with `--port`.

| File | What |
| --- | --- |
| `aic.sqlite` | The default storage (SQLite on this computer). Shown as "Local" on the screen |
| `keys.json` | The person's connection ID and the AI's connection ID. Readable only by the owner. The DB holds only hashes |
| `run.json` | The process number, port, address and loaded plugins of the running core. Deleted when it stops |
| `core.log` | The log of a core started in the background |
| `connections.json`, `secrets.json` | External connection definitions and secret values |
| `settings.json` | Settings such as the screen language |
| `registry.json` | The registry site address and the publish key |
| `update-check.json` | The last result of the new version check (section 7) |
| `usage-stats.json` | Whether usage stats are on, the counts of days not sent yet, and the last report sent (section 7, [registry.md](registry.md) section 6). Not there at first |
| `plugins/` | Plugins the person installed, the install record `installed.json`, notices `advisories.json`, and old folders from before a change `.old/` |
| `watch-codex.log` | The log of the Codex watcher started by the core |

### 3.1 The AppData copy made by Microsoft Store apps (Windows, 2026-12-08)

1. **What happened.** An app installed from the Microsoft Store (MSIX, such as Claude Desktop) and the processes it starts (the `aic bridge` a chat app starts, and the core the bridge starts in the background) write files under `%USERPROFILE%\AppData` not to the real folder but to a copy of the app's own (`%LOCALAPPDATA%\Packages\<package>\LocalCache\Local`, and `LocalCache\Roaming` for Roaming). When reading, a file that is in the copy is read from the copy, and a file that is not is read from the real folder. On another PC the old default folder `%LOCALAPPDATA%\aic` was split this way. Claude installed from the Store read `aic.sqlite` and `keys.json` from the copy together with `run.json` and the WAL files from the real folder, and that seems to be what broke the DB. Its bridge also got 401 when it connected with the copy's connection ID to the core that the real folder's `run.json` pointed to.
2. **The default folder moved out of AppData.** The order is `AIC_HOME`, an existing `%USERPROFILE%\.aic`, an existing old `%LOCALAPPDATA%\aic`, and `%USERPROFILE%\.aic` if neither exists (`defaultDataDir` in `paths.ts`). The old folder is not moved automatically, because moving it from inside a Store app would move a mix of the copy and the real folder. The person moves it.
3. **A split copy is reported.** If the data folder is under `%LOCALAPPDATA%` or `%APPDATA%`, AIC looks for a folder with the same relative path under `Packages\*\LocalCache\Local` (`Roaming` for `%APPDATA%`). If Packages cannot be read, there is taken to be no copy. If there is a copy, AIC writes a probe file `.aic-virt-probe-<process number>` in the data folder, checks whether it shows up in the copy to see whether this process writes to the copy, and then deletes it. Without a copy it does not write the probe file, because for a process that writes to the copy, that write would create the copy folder. If this check fails, the core still starts.
   - If there is a copy, the same English guidance goes to the core start log (one line), `aic status` (`dataFolderWarning` with `--json`), `data_folder_warning` of `start_work`, and the text shown when the bridge or `aic open` could not start the core. The guidance is one sentence on what is wrong and the steps to fix it: run `aic stop` in PowerShell opened from the Start menu (not a terminal inside a chat app), back up the data folder and the copy folder, move the data folder to `%USERPROFILE%\.aic` or set `AIC_HOME` to a folder outside AppData, and start all chat apps again.
   - If there is no copy but the old folder is in use, only the core start log and `aic status` get a short note recommending the move.
   - The screen was not changed.
4. **When the connection ID is refused, no new core is started.** If a core answers at the address in `run.json` (or at the port when there is none) but refuses the connection ID of this data folder (401, 403), it is not taken as stopped. It may be a core started with a different data folder, or a Store app may have read the connection ID from the copy. Starting a new core anyway would put two cores on one data folder or open the DB in the copy.
   - `aic status` says neither running nor stopped and gives the reason (`refused` with `--json`).
   - `aic start`, `aic open` and `aic bridge` do not start a core and end with an error that gives the reason. When a bridge already connected to a chat app reconnects, it does not start a core either and returns the text as a JSON-RPC error. If there is a copy, the guidance of item 3 is added.
   - `aic stop` does not send that core a stop request and leaves `run.json`. It says why it did not stop it and ends with exit code 1.
5. **Folders under AppData cannot be chosen as SQLite storages (rawdev 2026-12-08).** The same copy problem would happen ([storage.md](storage.md) section 4 item 9, `appdata_folder`, and section 5). Storages already registered under AppData and `--db sqlite:<path under AppData>` are not blocked; they are reported in the core start log and in `aic status` (`storageFolderWarnings` with `--json`). `--db` is not kept in `run.json`, so it is reported only in the start log.
6. **Tests.** This PC has no process started through MSIX, so real writes to the copy were not checked. The tests imitate the copy with LOCALAPPDATA and a copy under Packages in a temporary folder (`packages/cli/src/appdata.test.ts`).

## 4. Commands

All commands take `--port` and `--data`. Help is `aic help` and the version is `aic --version`. The output and error text of the `aic` command are in English, because after the open source release most users cannot read Korean ([999 section 4.2](../history/999_decisions.md)).

| Command | What it does |
| --- | --- |
| `aic start [--background]` | Starts the core (storage, screen, MCP). Closing the window or pressing Ctrl+C stops it. With `--background` it starts in the background and returns right away. If it is already running with the same data folder, it does not start a new one and reports the address. Takes `--db <DSN>`, `--connections <file>` and `--secrets <file>` |
| `aic stop` | Sends a stop request (`POST /api/stop`, person's connection ID) to the core started in the background. The core closes the storage and ends on its own, and the WAL is merged into the main file so `aic.sqlite` becomes a file that opens on its own. An old core that does not accept the request is stopped with a signal |
| `aic open [--print]` | Opens the screen in the browser. If the core is off, it starts it in the background. With `--print` it only prints the address |
| `aic status [--json]` | Shows whether it is running, the address, the data folder, and the loaded plugins and versions (those the person installed are marked `[installed]`). If there are plugin notices to answer, they are listed at the end |
| `aic setup <chat app>` | Registers the MCP server `aic` with an AI chat app (section 5) |
| `aic bridge` | Connects a standard input/output chat app to the core's HTTP MCP. This is the command the chat app calls (section 6) |
| `aic watch [--document <id>] [--timeout <seconds>]` | A command the AI starts in the background (section 6.3) |
| `aic watch --thread <UUID>` | Puts AIC notifications into a Codex conversation and keeps waiting. Usually the core starts it |
| `aic watch --check-codex [--thread <UUID>]` | A check that only reads the shared Codex server and the conversation. Needs no AIC data or connection IDs |
| `aic check-link <connection> [--yes]` | Checks whether an external connection's server follows the aic-link rules (for vendors, [external-links.md](external-links.md)) |
| `aic export-sample <work id> --out <file>` | Exports a work's history as a plugin example file (`aic-sample/1`) (for makers, [plugin-system.md](plugin-system.md) section 10) |
| `aic copy-db --to <DSN> [--from <DSN>]` | Moves all tables of the storage to an empty DB and checks the row count and bytes of each table. The originals of large files are moved too. It does not run if the core of that data folder is running ([storage.md](storage.md)) |
| `aic export --out <file> [--storage <name>]` | Exports the whole storage as one SQLite file ([Export all] on the screen) |
| `aic export <work id> --out <file> [--originals]` | Exports one work together with its outputs. If the name ends in `.zip`, it is the same zip bundle as the screen's work export |
| `aic import <file> [--storage <name>] [--yes]` | Adds the works of an exported file (SQLite or zip) to the storage. It first shows what it will do and asks |
| `aic login`, `aic logout` | Gets or deletes the registry site key ([registry.md](registry.md) section 2) |
| `aic plugin new <id> [folder]` | Makes a new plugin folder from the starter template. `--title` gives the name |
| `aic plugin guide` | Shows the plugin guide |
| `aic plugin pack [folder]` | Checks the folder and makes a bundle file. If `build.mjs` exists, runs it first |
| `aic plugin publish [folder]` | Makes the bundle and publishes it to the site. Runs `build.mjs` first |
| `aic plugin search <text>` | Searches the site |
| `aic plugin install <id>[@version] \| <bundle file or address> \| <folder>` | Downloads and installs. Dependencies are downloaded too. A folder is checked and bundled, then installed |
| `aic plugin inspect <id>[@version] \| <bundle file or address> [--out <folder>]` | Downloads without installing and only unpacks into a folder (security check before installing) |
| `aic plugin update [id]` | Changes plugins the person installed directly to a new version |
| `aic plugin remove <id>` | Removes an installed plugin. Work data stays |
| `aic plugin list` | Shows installed plugins, the latest versions on the site, and notices |
| `aic plugin state` | Shows the state id of the current setup and uploads it to the site (`--no-upload`) |
| `aic plugin sync <state id>` | Makes this computer's setup match that state (with `--exact`, removes what is not in the list) |

The common options of `plugin` commands are `--registry <address>`, `--yes` (do it without asking), `--restart` (restart the running core without asking) and `--force` (allow a lower version). The core reads plugins only at startup, so after installing, changing or removing, if the core is running it asks whether to restart. Installation rules and the site's promises are in [registry.md](registry.md) section 6.

## 5. Registering AI chat apps: `aic setup`

`aic setup` registers all four chat apps (`claude-code`, `claude-desktop`, `codex`, `gemini-cli`) as a standard input/output MCP server that calls `aic bridge` ([032 section 35.1 item 1](../history/032_common_protocol_detail_design.md)).

| Chat app | How it is registered |
| --- | --- |
| Claude Code | `claude mcp add --scope <scope> aic -- <node> <aic.js> bridge ...`. The scope is changed with `--scope` (default `user`). If it already exists, it is removed in the same scope and added again |
| Claude Desktop | Writes `{ command, args: [..., "bridge"] }` to `mcpServers.aic` in `claude_desktop_config.json`. Other entries stay as they are, and the original file is kept as `.aic-bak` before writing. `--config` picks the file. Claude Desktop must be restarted after registering |
| Codex | `codex mcp add aic -- <node> <aic.js> bridge ...` |
| Gemini CLI | `gemini mcp add --scope user aic <node> -- <aic.js> bridge ...` |

- **The chat app settings have no connection ID or address.** `aic bridge` reads them from `keys.json` and `run.json` in the data folder (if the environment variables `AIC_KEY` and `AIC_URL` exist, they come first). It is a command called by the same person on the same computer, so it can read them. The connection ID is not copied into one more settings file, and the settings do not need fixing when the connection ID is made again ([999 section 4.1](../history/999_decisions.md)). Earlier, the address and AI connection ID were written into Claude Code and Gemini CLI, but when the core was off the connection failed and the AI could not read the MCP guide text, so all were changed to the bridge.
- The command the chat app calls is written not as the name `aic` but as the absolute paths of the Node executable and the installed `aic.js`. On Windows the global command is `aic.cmd`, and each chat app handles PATH and `.cmd` differently. When called through `npx`, that path may be deleted, so a global install is recommended.
- The Claude Desktop settings file is `%APPDATA%\Claude\claude_desktop_config.json` on Windows and `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS. For Claude installed from the Microsoft Store, if a file exists under `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\`, that one is used. There is no Claude Desktop for Linux, so it prints the settings content and stops.
- If the `claude`, `codex` or `gemini` command cannot be found, it prints the command or settings text for the person to run and stops.
- Installing a Claude Code skill at install time was put off until later.

## 6. The order in which the core starts

### 6.1 When the AI chat app starts

Work starts in the AI chat app. Earlier, the person started the core separately and copied a long text from the screen to send to the AI, but that routine was removed ([999 section 4](../history/999_decisions.md), [032 section 35.1](../history/032_common_protocol_detail_design.md)).

1. **When the chat app starts, the bridge starts the core.** The chat app calls `aic bridge`, and if the core is off the bridge starts it in the background, because a person without a shell cannot run `aic start` every time. That core stays after the chat app closes and is stopped with `aic stop`. No way to start the core automatically when the computer starts (Task Scheduler, launchd) was made.
2. **The bridge reconnects on its own.** When the core restarts (after installing a plugin, or after `aic stop`), it does not know the old MCP session (404). When the core is off, it does not accept connections. Only in these two cases does the bridge look up the address again (starting the core in the background if it is off), resend the initialize and initialized that the chat app first sent, and then send the request once more. A request that was cut off while being sent is not sent again, because the core may already have processed it. Even without `run.json`, if the port answers with this data folder's connection ID (a core started from source), it connects to that core. If that core refuses the connection ID of this data folder, no new core is started (section 3.1 item 4).
3. **When the chat app closes, the bridge closes the session.** When standard input ends or it receives a signal, it closes the core's MCP session (DELETE, 1.5-second limit) and ends. When the session is closed, the core gives the cursor held by that conversation back to the person. If it did not close, another conversation would wait 5 minutes or for the person's [Take back] ([cursor.md](cursor.md)). 1.5 seconds is chosen so it finishes before the chat app closes standard input and stops the process 2 seconds later.
4. **When the person asks to work with AIC, the AI calls `start_work`.** This is the first line of "When you start" in the MCP guide text. The AI does not call it in a conversation where the person did not mention AIC, because a screen opening out of nowhere would surprise the person. The core opens the screen in the browser only when there is no notification connection (`/api/events`) with the person's connection ID (`screen`: `opened`, `already_open`, `not_opened`). The `aic watch` connection uses the AI's connection ID, so it does not count as a screen. If the environment variable `AIC_NO_BROWSER` is set, the screen is not opened.
5. **How to wake is given by the response of `start_work` (`wake`),** because it differs by chat app. Claude Code gets an `aic watch` command to start in the background. Codex passes the shell's `CODEX_THREAD_ID` as `codex_thread` and calls `start_work` again, and the core starts `aic watch --thread` as a child process (one per conversation).
6. **The text the person sends to the AI is one line.** Only when the AI has not connected, the screen shows one English line meaning "Please start AIC work. Call start_work of the MCP server aic first." The speech bubble button on the top bar shows whether the AI has connected.
7. **One core per data folder.** One core runs for one data folder on one PC, and the chat apps connect to that core. The core does not limit the number of chat apps. When several conversations edit the same work, the cursor decides the order.

### 6.2 `aic start`

`aic start` and `main.ts` in the source call the same `startCore`. `aic start` writes the screen address and a short start guide to the terminal. If Codex is installed, it also checks the shared Codex server. If a server can be reached, it uses it as is; if not, it starts `codex app-server --listen unix://` as a child of AIC. `aic stop` stops only the server this AIC started. Even if Codex is missing or cannot be started, AIC starts normally, and with `AIC_NO_CODEX_SERVER=1` it does not do this. Detailed operation on the Codex side is in `packages/cli/README.md` ([032 section 35.7](../history/032_common_protocol_detail_design.md)).

### 6.3 `aic watch`

`aic watch` is how the AI notices changes in AIC. It is not only for switches ([999 section 4](../history/999_decisions.md)).

- **When it ends.** It prints one line and ends when one of these appears: a switch proposal that needs the AI's answer, a selection by the person that the AI has not read yet (something the person pointed at on the screen and sent with words), or the result of a work start the AI opened with `create_document` (the person chose or cancelled). It does not end for something the person only picked and did not send. It does not end again for a selection the AI has already read.
- **Exit codes.** 0 means there is a proposal to answer or a selection to read, 2 means it could not choose a work, 3 means it cannot reach the core, and 4 means time ran out or it stalled ([035 section 4](../history/035_install_design.md)).
- **It watches one work (2026-12-07).** One command watches one work, so the AI keeps one running for each work it works in, started with `--document <work id>`. When it starts working in another work, it starts a command for that work too. Started without `--document`, it watches the only work when there is one, and otherwise the work the person opened last on the screen; while it runs, it stays on that work when the person opens another work (2026-12-09). The line it prints when it ends names the work and says to start it again with `--document` and that work id. Only when no work is open on the screen does it end with code 2 and a list to choose from. A command started with `--document` does not move.
- **The core does not start it on the AI's behalf.** Watch wakes the AI when a command started by the AI's chat app ends, so a command the server started would wake no one. Instead, if the AI has never started watch in a work, the core tells it once per connection and per work, in the first response of a work tool, to start the command with that work's id (before 2026-12-07 it was once per connection). An AI that started it and then let it stop is told in every response to start it again with `--document`. A Codex conversation that gave its conversation id to `start_work` does not get this notice. Codex is the exception: the `aic watch --thread` started by the core puts notifications into the Codex conversation queue.
- **Watch for Codex.** It follows the work that the AI of that conversation is working on. If the same conversation moves to another work, the process stays as it is and only the watched work changes. While the AI of that conversation has not called a work tool yet, it watches the work the person opened last on the screen, skipping works that another AI conversation opened with `create_document`. Once the AI calls a work tool, that work comes first, and after that it does not move when the person opens another work on the screen (2026-12-07). A watch that picked a work from the screen does not move either; only the AI's work tool calls move it (2026-12-09). The AI's work is kept only in memory, so after the core restarts the watch keeps the work it watched last. Before the connection is checked, notifications are not put in the queue, and notifications with an unknown result are not resent automatically (the person resends them with `--retry-pending`). The old name `aic watch-codex` remains and does the same thing.
- **It wakes only for a selection sent through its own core (rawdev 2026-12-14).** Selections are saved in the DB, so when two cores use the same DB each can read the other's. For each work, the core keeps in memory the id of the last selection sent to it, and wakes watch only for that one. So a selection sent through another core, or before the core was restarted, does not wake it. Switch proposals waiting for the AI's answer are not told apart this way.
- **So the person can know.** The eye icon on the top bar of the screen shows whether watch is watching the current work: on, watching another work (with that work's name), briefly off (the AI is working), or off. Off means that the AI's watch is not running in any work (2026-12-07). After a selection is sent, the status line shows in full: "If the AI does not respond, ask the AI whether aic watch is running".

## 7. New version notices

`aic start` and the running core check the latest version of `aicommunicator` on npm and the latest versions of plugins on the registry site once a day, and only report them. The person installs with the command that was reported. If the core changed itself while running, work could be cut off. During implementation rawdev first mentioned a way that asks and installs, then went back to "Just notify" ([035 section 14](../history/035_install_design.md)).

- **What it checks.** `version` from npm's `https://registry.npmjs.org/aicommunicator/latest`, and `GET /api/plugins/<id>` on the site. For plugins it looks only at those the person installed directly from the site (`origin` is `installed`, and the install record has the site address and `direct: true`). Plugins in the install package change together when the install package gets a new version, and plugins that came in as dependencies are left out because `aic plugin update` would not make their notice go away.
- **When.** Before `aic start` starts the core, and when a running core first comes up. The result is kept in `update-check.json` in the data folder, and it does not ask again before 24 hours pass. When a core has been running for more than a day, it checks again when the screen or the AI reads the result, and when the AI calls `start_work` it asks again if the last read is more than an hour old. This is because a core started at boot and left running for days did not report versions published after it started (rawdev 2026-12-04). The file holds only the latest version and compares it with the current version on every read, so when the person installs a new version the notice disappears without waiting a day.
- **It does not take long.** Each request gives up after 2 seconds. Even if it fails, startup is not delayed or stopped, and the person is not told. This keeps a warning from appearing at every start on a computer that cannot reach the internet.
- **What is sent.** Only the package name to npm, and only plugin ids to the site. The site news request (`GET /api/home`, below) sends no values at all. Even if there is a key signed in to the site, it is not attached. No users, works or keys are sent. The `X-AIC-Client` header on plugin bundle downloads (aic version, operating system, AI app name, why it downloads) is sent only while the person has turned usage stats on, on the screen. Usage stats are off by default ([registry.md](registry.md) section 6).
- **Usage report (aicommunicator 1.2.0).** Apart from the new version check, only while the person has turned it on with the [Send usage stats] button in the top bar of the screen, the core sends a usage report to the registry site once a day. It is off by default, and before it is turned on, the screen shows the next report, exactly the JSON that will be sent. While it is off, each time the core starts the first screen shows a band asking to turn it on ([Later] closes it only while that core runs, and [Do not show again] hides it for good); the band's buttons alone never turn it on. The report holds only the UTC day, the aicommunicator version, the operating system, the names of the AI apps that connected that day, and for each plugin whose screen was opened that day its id, version and how many times it was opened. Only plugins from the registry site or in the install package are counted. Work content, document and file names, paths, work ids, the computer id, any install id, accounts and keys are never sent. Only finished days are sent; a failed send is tried again next time, and days older than 7 days are dropped. The counts not sent yet and the last report sent are in `usage-stats.json` in the data folder, and the screen shows its path. With `AIC_NO_STATS=1`, nothing is collected or sent even if it was turned on, on the screen. The details are in [registry.md](registry.md) section 6.
- **Terminal.** It is written after the `Screen:` line, before the start guide. If there is a new install package, it says to run `aic stop`, `npm i -g aicommunicator` and `aic start` in that order, because on Windows the native files held by a running core cannot be deleted or overwritten, so installing while it runs can fail. If there are new plugins, it suggests `aic plugin update`.
- **Screen.** One line, "A new version is available", appears at the top of the host screen. Clicking it opens four lines of commands and [Copy]. There is no button that installs. Pressing [Close] hides those versions in this browser, and they appear again when an even newer version comes out. The screen gets the result with `GET /api/updates`, which only the person's connection ID can read. The AI's connection ID gets 403, and it is not shown to the AI. In the opened list, a plugin installed from the registry site this computer uses links to its page on the site (`<site>/plugins/<id>`, new window). Plugins installed from other places have no link. aicommunicator itself has no link either, because there is no page that says what changed between versions; the npm page would only repeat the install command.
- **Plugin site news (rawdev 2026-12-15).** In the same once-a-day check, the running core also reads `GET /api/home` from the registry site, with no query values, keys or cookies, and without following redirects. From its `recent` and `popular` lists (official plugins included) it keeps only each plugin's id, name and the time its latest version was published, in `update-check.json`. The answer is treated as untrusted: an answer over 256KB or a list of more than 50 items is not used at all; items whose id is not a plugin id, whose time cannot be read, or that the site has suspended are dropped; names lose control and invisible characters and are cut to 100 characters. The core builds the link addresses from the registry site address and the id, and does not use any address in the answer. News is read again only after a day, even when `start_work` checks every hour, and while a core runs, a failed read is not tried again for a day. It reads the registry site this computer uses, the same as the new version check, but only when that address is https or http on this computer, because the screen links only to those. `aic start` in the terminal does not read it.
- **Where the news goes.** Only the person's `GET /api/updates` carries it, as `site: { checkedAt, home, items: [{ id, title, url }] }`. The `updates` of `start_work` does not, so names written by other people never reach the AI. The update line shows "New on the plugin site: N plugins" only when there are plugins this browser has not seen yet. Opened, it lists each name as a link to its page on the site and a link to the site home, all opening in a new window, and names go in only as text. [Close] keeps those ids in this browser's localStorage (`aic-site-news-seen`). The first time a browser reads the news, it counts everything as seen and shows nothing, so a new user does not see the whole list as new. The plugin window also has two small links under the installed list, "Find more plugins" (the site home) and "Community" (GitHub Discussions). No link carries values that tell people or computers apart, such as `?from=aic`.
- **It cannot be turned off.** The person cannot turn the new version check off. rawdev removed the old `aic start --no-update-check` on 2026-12-04. So that old start commands (for example a start-at-boot entry on another computer) keep working, the option is still accepted but ignored: AIC prints one line, "The --no-update-check option was removed; AIC checks for new versions.", and checks as usual. It is not passed to a core started in the background either. A core running from source does not know the install package version, so it skips the npm check.

## 8. Notices for removed plugins

When the registry site suspends or removes a plugin because of a report, computers that already installed it are told. Removing it is always the person's choice. Even the most severe urgent level does not remove a plugin without consent. Instead it blocks that plugin until the person answers, and asks whether to remove it with a serious warning. Only the person answers, on the screen. The AI has no tool to answer, and there is also no `aic` command that records [Keep using], because an AI with a shell could call it ([999 section 4](../history/999_decisions.md)).

On the `aic` command side, `aic plugin list`, `install` and `update` read the site's `GET /api/advisories`, waiting up to 5 seconds. `aic status` and `aic plugin list` show at the end the number of items to answer and why, and say to answer on the screen or remove with `aic plugin remove <id>`. A running core reads it once after starting and then every 6 hours. The handling for each level and the shape of the notice list are in [registry.md](registry.md) section 8.

## 9. Environment variables

| Name | What it does |
| --- | --- |
| `AIC_HOME` | Data folder |
| `AIC_KEY`, `AIC_URL` | The AI's connection ID and core address used by `bridge`, `watch` and `export-sample`. If missing, read from the data folder |
| `AIC_REGISTRY` | Registry site address |
| `AIC_NO_UPDATE_CHECK` | Turns off the new version check and the plugin site news (if not empty and not `0`) |
| `AIC_UPDATE_REGISTRY` | The npm address used for the new version check (for testing) |
| `AIC_NO_STATS` | Turns usage stats off (if not empty and not `0`). Even when they were turned on on the screen, bundle downloads carry no `X-AIC-Client` header, no usage report is collected or sent, and the screen cannot turn them on |
| `AIC_NO_BROWSER` | Does not open the screen in the browser (tests, computers without a display) |
| `AIC_NO_CODEX_SERVER` | Does not manage the shared Codex server |
| `AIC_CODEX_BIN` | Codex executable |
| `AIC_LANG` | The language when no screen language has been chosen |
| `AIC_CURSOR`, `AIC_CURSOR_IDLE_MS` | Turning off the cursor and the time before it returns on its own ([cursor.md](cursor.md)) |
| `AIC_PRESENCE_IDLE_MS` | An attached AI conversation that sends no request to that work for this long (milliseconds) drops out of the marks in the top bar. The default is 5 minutes, and 0 means nothing drops out. When a Codex connection whose conversation number is unknown is linked to `aic watch`, connections with no requests for this long are also left out of the candidates ([cursor.md](cursor.md) section 11 item 2, section 12.8) |

## 10. Removed and later

- **The sync folder was removed.** The feature that moved the default storage into a folder such as Google Drive (`--sync`, `AIC_SYNC_DIR`) was deleted on 2026-11-25. Between two computers, and to other people, the person hands over an exported file directly. Instead, the screen shows the location of the local storage file, says there is no automatic backup, and has a [Save a copy] button ([032 section 35.5](../history/032_common_protocol_detail_design.md), [999 section 4](../history/999_decisions.md)).
- **Executable distribution.** An installer and a tray app for people who do not know Node.js will be made after the npm package. At that point, a way must be decided to keep the native module of `better-sqlite3`, the wasm file of `quickjs-emscripten`, and the screen and plugin files together with the executable.
- **Claude Code skill.** Installing a skill at install time was put off.

## 11. Where the code is

| What | File |
| --- | --- |
| Command parsing and help | `packages/cli/src/aic.ts` |
| Start and registration logic | `packages/cli/src/app.ts`, `run.ts`, `paths.ts` |
| Reporting the AppData copy (section 3.1) | `packages/cli/src/appdata.ts` |
| Chat app registration | `packages/cli/src/setup.ts` |
| Standard input/output connection | `packages/cli/src/bridge.ts` (does the same job as `packages/stdio-bridge`) |
| Watching | `packages/cli/src/watch.ts`, `watch-codex.ts`, `codex-server.ts` |
| Plugin commands | `packages/cli/src/plugins.ts` |
| Export and import | `packages/cli/src/transfer.ts` |
| Starting the core | `packages/core/src/start.ts` (`startCore`), `packages/core/src/main.ts` (when starting from source) |
| Starting work (`start_work`) | `packages/core/src/workstart/workstart.ts` |
| New version check | `packages/core/src/registry/updates.ts` |
| Making the install package | `packages/cli/build.mjs` |
| Guide for people | `packages/cli/README.md` |

## 12. Local network connections (`--lan`)

rawdev 2026-12-02: "When aic starts, I made it so only local connections are allowed. Can you change it so the local network starting with 192.. can connect too, besides local?", "Make it an option", "Put the option feature in when aic starts". This is for opening the screen from another computer or a phone in the same home, and for attaching an AI on another computer.

1. **How to turn it on.** It opens only when started with `aic start --lan` (it may be used together with `--background`). It is not always on because the core is http, so the connection IDs travel without encryption. Another person on the same network who sees the connection ID can read and edit all works, and cafe and office Wi-Fi also use `192.168`. The default stays as now: this computer only.
2. **Accepted addresses.** With `--lan`, the core listens on `0.0.0.0`, and when a connection comes in, it closes it right away unless the peer address is this computer (`127.0.0.0/8`, `::1`, `::ffff:127.x`) or `192.168.0.0/16` (including `::ffff:192.168.x`). Other `192.x` addresses are internet addresses, and `10.x` and `172.16~31.x` are not opened this time.
3. **Host and Origin.** The check that blocks other sites from getting in by swapping names (`checkLocalRequest`) stays as is. With `--lan`, it also accepts Host and Origin that are literal IPs in `192.168.0.0/16` (`192.168.a.b:<port>`). Names (domains) are not accepted. The return address for external connection sign-in still accepts only `127.0.0.1`, so external connection sign-in is done in the browser of the computer where the core runs.
4. **Notice text.** At start, it shows the screen address (`http://192.168.a.b:<port>/#key=...`) for each `192.168` address of this computer, and says in one line: "Anyone on this network who sees the connection ID can read and edit the works. Use only on a trusted network." It also says that an AI on another computer connects with `aic bridge` on that computer, given `AIC_URL=http://192.168.a.b:<port>/mcp` (the bridge uses this address as the MCP address as is) and `AIC_KEY` (the AI's connection ID in this computer's `keys.json`). The AI's connection ID value is not printed. On the first start, Windows Firewall asks whether to allow connections for node.exe, and allowing private networks only is enough.
5. **State.** It writes `lan: true` to `run.json`, and `aic status` shows "Network: this computer and 192.168.x.x". The address used by tools on this computer (`url` in `run.json`) stays `127.0.0.1`. If it is already running without `--lan`, `aic start --lan` says to stop it and start again.
6. **What does not change.** Connection IDs and participants (all devices with the same person's connection ID are the person, and all AI connection IDs are the AI), the cursor (an AI conversation on another computer gets its IP added in the screen bar, [cursor](cursor.md)), and the core that the bridge starts in the background (always this computer only).
7. **Waking an AI on another computer does not work yet (rawdev 2026-12-08).** The AI on the other computer can call tools, but the core cannot wake it when it is idle. For Codex, the core starts `aic watch --thread` on its own computer, and that talks to the shared Codex server of the core's computer, because the Codex link file (`~/.codex/app-server-control/app-server-control.sock`) works only on the same computer. For Claude Code, the `aic watch` command that `start_work` gives has the core computer's paths and no core address. When the person types in the chat on the other computer, the AI reads the selection with `read_selection` and continues. The fix that was looked at: `aic bridge` on the AI's computer starts the waker there and the core only receives connections. It was put on hold because it changes the bridge, which every chat app uses, for a case no one uses yet. Codex starts stdio MCP servers such as `aic bridge` as the person's account, outside its Windows sandbox, and gives them neither `CODEX_THREAD_ID` nor `CODEX_HOME` (openai/codex c4bb39d, `codex-rs/rmcp-client/src/stdio_server_launcher.rs`, `codex-rs/rmcp-client/src/utils.rs`), so a bridge registered by the chat app does not know the conversation id, and the core gets it from `start_work`'s `codex_thread`. An `aic bridge` started by hand in Codex's shell, by the person or by Codex, has the shell's `CODEX_THREAD_ID`, so the bridge puts that value in the header `x-aic-codex-thread` of its requests to the core (2026-12-11). With this number, the core treats the same Codex conversation connecting again with a new MCP session as one conversation ([cursor.md](cursor.md) section 12.8). The core trusts this header only for connections from this computer (loopback), so a number sent by a bridge on another computer is not used.

## Decision records

- [999 section 4.1](../history/999_decisions.md): local network connections only when started with `aic start --lan` (section 12)

- [999 section 4.1](../history/999_decisions.md): roles of MCP and the CLI, npm first, package name, no connection IDs in settings files, the bridge starts the core, new version notices
- [999 section 4](../history/999_decisions.md): work starts in the AI chat app, the role and display of aic watch, watch for Codex, removal of the sync folder, notices for removed plugins
- [999 section 4.2](../history/999_decisions.md): English command output
- [035](../history/035_install_design.md): section 3 (package and name), section 4 (commands), section 5 (data folder), section 6 (chat app registration), section 8 (build), section 11 (what rawdev decided), section 14 (new version notices)
- [032 sections 35.1, 35.5 and 35.7](../history/032_common_protocol_detail_design.md): start order, removal of the sync folder, Codex delivery connection
- [032 section 33 item 12](../history/032_common_protocol_detail_design.md): closing the session when the chat app closes
- [036 sections 6 and 20](../history/036_plugin_registry_design.md): `aic plugin` commands, handling notices for removed plugins
