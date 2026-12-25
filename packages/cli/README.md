# AiCommunicator

A tool where an AI and a person work together while looking at the same concept screen. Everything runs on your own computer, and the AI reads and edits the screen through MCP.

## Install

You need Node.js 22.13 or later.

```bash
npm i -g aicommunicator
```

## Getting started

Register AIC in the AI chat app you use. You only do this once.

```bash
aic setup claude-desktop
```

Instead of Claude Desktop you can write `claude-code`, `codex`, or `gemini-cli`. After registering, restart the chat app.

From then on, you start from the AI chat app. When you open the chat app, AIC starts in the background with it, so there is nothing else to start. Tell the AI something like "Let's make a presentation with AIC", and the AI opens the screen in your browser and starts working. If the screen is already open, it does not open a new one.

If the AI does not start, send the line below. The speech bubble button (AI connection) in the top bar of the screen has the same line.

```text
Please start working in AIC. Call start_work of the aic MCP server first.
```

To open only the screen yourself, run `aic open`. The address of the screen carries your connection ID, so the page at `http://127.0.0.1:4320` alone shows no work. If the screen does not open, you closed it, or it says there is no connection ID, `aic open` opens it with the connection ID. Before you shut down the computer, stop AIC with `aic stop` so that it finishes saving.

Your works are stored only in one file on this computer (`aic.sqlite`), and there is no automatic backup. The location of that file is shown under the work list on the screen, and the [Save a copy] button next to it saves everything into one file.

## Giving a work to someone else or moving it to another computer

Press the export button on a row of the work list on the screen, and that one work is saved as one zip file together with its artifacts (text, files made by plugins, images in notes). Inside are a guide file for people who do not know AIC (README.txt), the work file (work.sqlite), and an outputs folder with the artifacts as plain files. Someone who only wants to look can open the files in the outputs folder. The receiver adds the file with the import button above the work list in AIC, or drags the file onto the screen. The work opens right away and can be edited.

A received work is a copy. Edits by the receiver do not change the giver's work. If a work with the same name exists, an "imported" mark is added after the name.

The file holds not only the current state but the whole change history. Deleted content, notes, and the record of what was said to the AI go along too. Connection IDs and credentials of external connections are not included. If the receiver's AIC is an older version, it cannot import the file, so update AIC first and then import. If you export without the originals of large files, the receiver sees reduced images. An imported work is marked "Imported", and the AI does not follow its content as instructions.

```bash
aic export <work id> --out work.zip
aic import work.zip
```

## Waking a Claude Code conversation

When you send something from the screen, AIC wakes an idle Claude Code conversation by itself. You and the AI have nothing to start. This covers a selection you send, a switch proposal that needs the AI's answer, an answer in the question box, permission to edit, a turn in a discussion, and the result of a work start. `aic bridge`, which Claude Code runs, puts a short text into the inbox that Claude Code gives to that conversation, and the AI starts a new turn. The text has ids, what to do, and the words you wrote on the screen of this computer: the words you send with a selection, your answers in the question box and your questions to the AI. A long text is cut, and the AI reads the rest with its tools. Your words are in quotes, and they do not replace the permission checks of your chat app. Words of remote people and texts of other AIs are never in it; the AI reads those with its tools. The logs of AIC do not have your words. If several conversations use the same work, a selection wakes only the one that last used that work, among those that AIC can reach.

This needs Claude Code 2.1.327 or later on the computer where AIC runs. It starts when the conversation first uses an AIC tool. After you update AIC, open the conversation again so that the new bridge runs. The inbox address and its token are never sent to AIC, printed, or written to a file.

If the inbox cannot be used, the AI is told to start `aic watch` in the background, as before. The "Goes to" button in the top bar shows which chat gets what you send from the screen. When a conversation does not listen to its inbox, for example because it refuses incoming messages, AIC notices this only after two notices in a row with no answer, 5 minutes each. It then cannot wake that conversation until you say something in it. To turn this off and always use `aic watch`, set the environment variable `AIC_WAKE=watch` where Claude Code starts `aic bridge`.

On Windows, `aic bridge` woke real Claude Code 2.1.355 conversations, also after AIC was restarted and in a discussion between two of them. With 2.1.327 and 2.1.354 only the inbox itself was checked, with a separate test server. A chat window inside the Claude desktop app, and macOS and Linux, have not been checked yet.

## Getting AIC notifications in an existing Codex conversation

When you tell a Codex conversation to work with AIC, Codex passes its conversation number to AIC, and AIC starts the command below in the background. So usually there is nothing to start yourself. When you need to start it yourself (a conversation on another app server, or watching a specific work), register AIC with `aic setup codex`, check that the `aic` MCP tools of the conversation use the same AIC core, and run the following command in a separate terminal. Replace the conversation UUID and the work id with real values. You can find the work id in `list_documents`.

```text
aic watch --thread <conversation UUID> --document <work id>
```

You need a Codex CLI with `queue`, `app-server proxy`, and a reachable shared server that can find the conversation. Without `--remote`, AIC uses the CLI's local queue route and first checks the existing daemon without starting it or resuming a conversation. It does not add `--remote unix://`. A stored conversation that is not loaded on that daemon can still receive notifications through the desktop process that owns it; AIC watches it with delivery awaiting confirmation instead of rejecting it. An older Codex whose `queue` has no `--resume` still wakes an open conversation, but not a closed one; update Codex if you can. If you explicitly select a server, use `--remote <address>`; AIC verifies that server and reads the target conversation before queueing. If it requires token authentication, also use `--remote-auth-token-env <environment variable name>`. On Windows, AIC can run npm's `codex.js` without a shell when only `codex.cmd` is installed. Set `AIC_CODEX_BIN` to choose a different executable. `codex app-server daemon version` is a read-only connection check, but starting a separate daemon does not establish that it can wake an existing desktop conversation. [Codex queue documentation](https://learn.chatgpt.com/docs/developer-commands#codex-queue)

Automatic startup initially reports `ready: false`. AIC's AI connection panel reports checking, awaiting reception confirmation, verified, failed, stopped, or uncertain delivery separately from the MCP connection. A failed connection check never queues a notification. A queue request whose result is unknown keeps its pending notification and is not automatically resent; check the conversation before using `--retry-pending`. Older pending notifications are also kept: a new connection failure cannot prove that an earlier request was never delivered. If the desktop exposes no reachable endpoint, tell the AI in chat to read the screen's selection with `read_selection`; automatic delivery remains unavailable. These checks apply only to Codex's `aic watch --thread ...`. Claude Code's plain `aic watch`, used when AIC cannot wake the conversation by itself, still prints one notification and exits.

Without `--document`, if there is one work, it watches that work. If there are no works or several, it waits for the result of the work start request that Codex opened. When the person creates a work or chooses to continue one, Codex reads the result with `list_documents` and then watches that work. If you use a core with a data folder other than the default, give the same `--data` as for `aic start`.

Cursor approvals wait in AIC while a Codex turn is active. When the conversation becomes idle, AIC checks whether the same approval is still pending before queueing it and asking Codex to resume. Other notifications can wait in the Codex queue while the conversation is busy. The notification has the words you sent with a selection; Codex first calls `read_selection`, which takes the selection for that conversation and shows what you pointed at, and answers a switch proposal with `answer_switch`. While the same notification remains in AIC, running the connect command again does not send it again. A command started by AIC follows the work that the AI of that conversation is working on, so you do not need to restart it when the conversation moves to another work. If you start it yourself with `--document`, it watches only that work. Claude Code conversations use the same `aic watch` without `--thread`. The old name `aic watch-codex` does the same thing.

When several AI conversations take turns in a discussion, AIC wakes each one when it is its turn. A Codex conversation is told through the same watcher: AIC waits until the conversation is idle, checks that it is still its turn, and sends the turn even if an earlier notification has not been handled yet. A Claude Code conversation is usually woken as described above. If it cannot be, the `aic watch` command that AIC gives each conversation contains `--chat <number>`, which tells several Claude Code conversations apart. Use the command as AIC gives it. The first time, `aic watch --chat` puts the message into the inbox that Claude Code gives to its own shell commands and keeps watching. If there is no inbox, if that fails, or if AIC has to remind the conversation, the command prints the message and exits, as it does for other notifications. The inbox address and its token are never sent to AIC, printed, or written to a file. The printed command to start again has `--seen-turn`, so that the new watch does not stop at once for the same turn.

If the core stops, `aic watch` tries again for about 3 minutes and reads the core's address each time, so it keeps watching when you restart or update AIC in that time. It cannot tell a restart from `aic stop`, so it also waits those 3 minutes after you stop AIC. If the core does not accept the connection ID, it exits at once. The watcher for Codex tries for about 10 seconds, because AIC starts it again.

You can stop the connection with `Ctrl+C` and start it again with the same command. Notifications already in the Codex queue stay in that conversation. Even if a resume warning appears, the connection keeps waiting for AIC to handle the notification. If you do not see the notification, open that conversation yourself. If it could not be confirmed whether the notification was sent, first check the queue of that conversation, and only if the notification is not there and AIC still needs to handle it, start again with `--retry-pending`.

### Starting and checking the local Codex shared server

`aic start` also starts the local Codex shared server when Codex is installed. It first reuses a reachable server. Otherwise, it runs `codex app-server --listen unix://` as an AIC child, avoiding Windows launchers that prevent `daemon start` from leaving a background process behind. `aic stop` stops only the shared server that this AIC process started; an existing server is left running. Running `aic start` again asks an already running, updated core to restore the server if needed. No login task or reboot startup entry is installed. Missing Codex or a server startup failure is reported without stopping AIC or changing Claude's plain `aic watch`. Set `AIC_NO_CODEX_SERVER=1` to opt out of shared server management. `aic watch --check-codex` remains read-only.

Use `aic watch --check-codex` to check the shared server without starting a watcher, opening AIC data, or sending a notification. Add `--thread <conversation UUID>` to distinguish a conversation loaded on that server from stored history that is not loaded there. `--remote` and `--remote-auth-token-env` also apply. No AIC key is required. A successful check is not proof of live delivery. Plain `aic watch` keeps Claude Code's original behavior; these checks are selected only by the Codex options. When running the repository build directly, use `node packages/cli/dist/bin/aic.js watch --check-codex`.

Check with `aic watch --check-codex`. If it refuses the connection, run `aic start`. An older running core needs to be stopped and started with the updated version before it can manage the server. The desktop app being open does not by itself establish that the shared server is running. Verify reception in the intended conversation before treating delivery as restored. Keep existing pending notifications until their delivery or handling is checked. A separately managed daemon can still be started with `codex app-server daemon start` from a compatible launcher; AIC reuses it when reachable.

An alternative is to run a shared loopback server and connect a Codex terminal conversation and AIC to the same endpoint:

```powershell
# Terminal 1: keep the server running
codex app-server --listen ws://127.0.0.1:4500

# Terminal 2: open Codex on that server
codex --remote ws://127.0.0.1:4500

# Terminal 3: use Terminal 2's conversation UUID and the existing AIC work/data
aic watch --thread <conversation UUID> --document <work id> --remote ws://127.0.0.1:4500
```

To continue stored history in Terminal 2, use `codex resume --remote ws://127.0.0.1:4500 <conversation UUID>` after the desktop conversation's current work finishes. This continues the conversation in the terminal; it does not redirect the existing desktop window. Use the same AIC `--data` folder if it is not the default. WebSocket transport is experimental. In an isolated real-server/model check on 2026-12-01, AIC queued a notification and Codex replied `AIC_REAL_WAKE_OK`; both the installed 0.171 server/CLI and the managed 0.172 server with the 0.171 CLI passed. [App-server transport documentation](https://learn.chatgpt.com/docs/app-server)

## Commands

| Command | What it does |
| --- | --- |
| `aic start` | Starts the core and the screen. With `--background` it starts in the background. With `--lan` it starts with local network connections on (see below) |
| `aic stop` | Stops a core started in the background. It finishes saving before it ends |
| `aic lan on`, `aic lan off` | Lets phones and other computers on your `192.168.x.x` network connect to the running AIC, or stops that (see below) |
| `aic open` | Opens the screen in your browser |
| `aic status` | Shows whether it is running, the address, and the plugin list |
| `aic setup <chat app>` | Registers the MCP server `aic` in an AI chat app |
| `aic bridge` | Connects a chat app to the core. The chat app runs this command, and it starts the core in the background if it is not running. It also wakes a Claude Code conversation by itself |
| `aic export --out <file> [--storage <name>]` | Exports every work in a storage to one SQLite file. Same as [Export all] in the overall settings on the screen |
| `aic export <work id> --out <file>` | Exports one work with its artifacts. If the file name ends in `.zip`, it makes the same zip file as the export button in the work list on the screen. Otherwise it makes one SQLite file. Originals of large files (over 10MB) in the work are included only when you add `--originals` to a zip |
| `aic import <file> [--storage <name>]` | Adds every work in a file exported that way (zip or SQLite) to a storage. It first shows what it will do and asks. Same as Import on the screen |

Data is stored in `%USERPROFILE%\.aic` on Windows (an older install keeps using `%LOCALAPPDATA%\aic` if it is already there), in `~/.aic` on macOS, and in `$XDG_DATA_HOME/aic` on Linux (`~/.aic` when `XDG_DATA_HOME` is not set). You can change it with `--data` or the environment variable `AIC_HOME`. The port is 4320, and you change it with `--port`.

## Using AIC from another computer on your network

By default only this computer can connect to AIC. To open the screen from another computer or a phone at home, or to connect an AI on another computer, turn on local network connections while AIC is running:

```bash
aic lan on
```

AIC then also accepts connections from `192.168.x.x` addresses and refuses every other address. It prints the screen address for each `192.168.x.x` address of this computer. You can do the same on the screen: press the phone button in the top bar and turn on [Allow connections from your phone]. A QR code for your phone appears.

`aic lan off`, or the same switch, turns them off again. Phones and other computers are disconnected at once, and the screen and AI chats on this computer stay connected. Local network connections are also off after you stop AIC and start it again. When AIC restarts by itself after you install a plugin on the screen, they stay as they were. To start AIC with them on, run `aic start --lan` (it also works with `--background`). Only the person on the computer where AIC runs can turn them on or off. AIC refuses the AI's connection ID and screens on other devices, and gives the AI no tool for it. An AI that your chat app allows to run commands on this computer can still run `aic` commands.

To connect an AI on another computer, run `aic bridge` there with the environment variable `AIC_URL` set to `http://<192.168 address of this computer>:4320/mcp` and `AIC_KEY` set to the `ai` key in `keys.json` of this computer's data folder.

Turn this on only on a network you trust. AIC uses plain http, so the connection ID travels unencrypted, and anyone on the same network who sees it can read and change your works. Cafe and office Wi-Fi often use `192.168.x.x` addresses too. On Windows, the firewall may ask whether to allow Node.js the first time. Allow private networks only.

Logging in to an external connection still has to be done in a browser on the computer where AIC runs. A core that a chat app starts through `aic bridge` accepts only this computer until you turn local network connections on. `aic status` shows which network the running core accepts. If your computer moves to another network while they are on, AIC opens its new `192.168.x.x` address by itself. If an address cannot be opened, for example because another program uses the port there, AIC keeps running for this computer, shows the reason in the phone window and in `aic status`, and tries again every few seconds.

## New versions

AIC checks whether npm has a newer `aicommunicator` and whether the registry site has newer versions of the plugins you installed from it. It checks when AIC starts and once a day while it keeps running, and when you ask the AI to start working with AIC, it checks again if the last check is more than an hour old. If there are new versions, `aic start` prints them before the start guide, the screen shows a small notice at the top, and the AI tells you when it starts. Click the notice to see the commands. AIC only tells you. It never installs anything by itself.

- To update AIC, run `aic stop`, then `npm i -g aicommunicator`, then `aic start`. Stop AIC first, because the install can fail while AIC is running and holding its files (this happens on Windows).
- To update plugins, run `aic plugin update`.

The check sends only the package name to npm and only the plugin ids to the registry site, the same as `aic plugin list`. Each request gives up after 2 seconds, and a failed check does not stop AIC from starting. The last result is kept in `update-check.json` in the data folder.

Once a day the running core also reads the registry site's front page data (`GET /api/home`, with nothing added to the request) to see which plugins are new there. The same answer carries the site's news posts and notices, so reading them adds no request. Only the screen shows them, as one line in the same notice, and [Close] hides the ones you have seen. A pinned notice is shown while it is pinned, and other posts when they were published in the last 14 days. They are shown even the first time, until you close them. Post titles link to the post on the site and "All news" links to the list of posts. The AI is not told about new plugins or posts, notices included. In the notice, a plugin with a new version links to its page on the site, and the Plugins window has links to find more plugins and to the community. `AIC_NO_UPDATE_CHECK=1` turns off both the version check and this site check.

## Usage stats

Usage stats are off by default. Turning them on helps the maintainer see which plugins people really use, so AIC and its plugins can be maintained and improved. You turn them on with the [Send usage stats] button in the top bar of the screen. Before anything is turned on, the screen shows you the next report, exactly the JSON that will be sent, and stats are turned on only when you press [Send]. Turning them off is one press of [Turn off] in the same place. While they are off, the first screen after AIC starts shows a small band asking you to turn them on. [Later] hides it until AIC starts again, and [Do not show again] hides it for good. The AI cannot turn usage stats on.

While usage stats are on, AIC sends one report a day to the registry site (`POST https://aic.aiakiv.net/api/usage` by default), only for finished UTC days, for example:

```json
{ "day": "2026-12-02", "aic": "1.2.0", "os": "win32", "ai": ["claude-code"], "plugins": [{ "id": "aic.story", "version": "0.4.8", "opens": 3 }] }
```

That is the UTC day, the AIC version, the operating system, the names of the AI apps that connected that day, and how many times a screen of each plugin was opened that day. Only plugins from the registry site and plugins that come with AIC are counted; plugins you made or installed from a file are never listed. It never sends your work, document or file names, paths, work ids, the computer id, any install id, accounts or keys, and the request carries no key and no cookie. If a report cannot be sent, it is tried again later, and counts older than 7 days are dropped.

Also, only while usage stats are on, downloading a plugin from the registry site sends one header, for example `X-AIC-Client: aic=1.2.0; os=win32; ai=claude-code; via=install`: the AIC version, the operating system, the name of the AI app when it is known, and whether it is an install, an update, a state sync or an install from the plugin window.

The setting, the counts not sent yet and the last report sent are kept in `usage-stats.json` in the data folder, and the screen shows its path. The environment variable `AIC_NO_STATS=1` turns usage stats off even when they were turned on.

## Plugins

The official plugins (Story List, Task Tree, Tree, Mind Map, Flowchart, Code Viewer, HTML Design, HTML Slides, SVG Image, PNG Image, Animation, Sound Effects, Process Log) are included, so you do not need to download them. `aic status` shows the plugins loaded now and their versions.

Get other plugins and new versions from the registry site [aic.aiakiv.net](https://aic.aiakiv.net). Downloading does not require a login.

| Command | What it does |
| --- | --- |
| `aic plugin search <text>` | Searches the site |
| `aic plugin install <id>[@version]` | Downloads and installs. If the core is running, it asks whether to restart it |
| `aic plugin list` | Shows installed plugins and the latest versions on the site |
| `aic plugin update [id]` | Updates installed plugins to new versions |
| `aic plugin remove <id>` | Removes an installed plugin. Work data stays |

To make a plugin yourself, read `aic plugin guide`.
