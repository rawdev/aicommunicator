# The start window and the desktop icon: pick an AI app and a chat, then start

> English translation of [the Korean original](../../ko/design/start-app.md). The Korean file is the source.

> 2026-12-23, decided by rawdev: it is a light icon on the desktop, and there is no separate program to install.

When the person double-clicks the AIC icon on the desktop, AIC starts and the start window opens. The person picks an AI app (Claude, ChatGPT or both) and a chat, AIC opens that app, and once the AI connects, the window becomes the work screen. The icon is optional. Telling the AI "Let's work with AIC" in a chat ([installation and the aic command](install-and-cli.md) section 6) works as before.

## 1. Shape

1. **No new program is included.** The icon runs `aic app`, a command of the installed aic, and the start window is a page served by the core (`/start.html`). Electron is not used, so there is no extra size, signing or separate update. The icon keeps working after aic is updated through npm. If a core of an older version is still running and has no start window, the window is not opened, and the page of item 8 says to run `aic stop` and click the icon again.
2. **The window.** On Windows and Linux, with Edge or Chrome, it opens with `--app=<address>` as a window without an address bar. Without them, it opens in the default browser. macOS always uses the default browser. `--app` leaves the address, which carries the connection ID, on the command line of the browser, and another account on a shared Mac could read it with `ps`. If one is already open, another one opens.
3. **Commands.** `aic app` opens the window, `aic app install` makes the icon (running it again gives the same result), and `aic app remove` removes it. If something that AIC did not make is in the same place, it is not overwritten or removed, and the command says so. Each icon carries a mark (`net.aiakiv.aic.start-app`) to tell them apart.
4. **Where the icon goes.**

| Operating system | Icon | What it runs |
| --- | --- | --- |
| Windows | `AIC.lnk` on the desktop | `conhost.exe --headless <node> <aic.js> app` |
| macOS | `~/Applications/AIC.app` | A small launch script, with the PATH of the shell that made the icon |
| Linux | `~/.local/share/applications/aic.desktop` | One `Exec` line |

5. **The console window on Windows.** Started with `conhost.exe --headless`, no console window appears. conhost ends with exit code 0 even when it could not start the program, so when the icon is made, a temporary file shows whether Node really ran. If it did not, the icon starts node in a minimized window. wscript (VBScript) is not used, because Windows is going to remove it.
   On macOS, an app started from Finder has no Homebrew, npm or `~/.local/bin` in its PATH, so it would not find the `claude` and `codex` commands. That is why the script contains the PATH. The Windows shortcut is made with `Shell.Application`. `WScript.Shell` turns characters outside the system code page into `?`.
6. **Nothing goes into the Start menu.** The Start menu is under `%APPDATA%`, so an icon made by an AI inside a Microsoft Store app would go to a copy that only that app sees ([installation and the aic command](install-and-cli.md) section 3.1). The desktop is outside AppData. A desktop moved to OneDrive is found by asking the system.
7. **What the icon contains.** The full paths of node and aic.js. `--port` and `--data` are added only when they differ from the defaults. A data folder set with `AIC_HOME` or `XDG_DATA_HOME` is added too, because the icon does not get the variables of the shell. It never contains a connection ID. aic run through npx is in a folder that may soon be removed, so it does not make an icon and points to `npm i -g aicommunicator`. The picture is the same as the favicon of the screen. On Windows and Linux it is `aic.ico` or `aic.png` in the data folder.
8. **When it cannot start.** Started from the icon there is no console, so errors would not be seen. So an error such as a port in use, a refused connection ID or an old Node version is written to `start-app-error.html` in the data folder and opened in the browser. If the data folder cannot be written, the temporary folder is used. Connection IDs are left out. This page appears only after aic.js runs. If the node or aic.js written in the icon is gone (the version folder of Node changed, or AIC was installed again elsewhere), double-clicking shows nothing. Run `aic app install` again then. The command also says this when it makes the icon.
9. **Closing the window leaves AIC on.** [Turn off AIC] in the start window stops it. If a discussion is running or an AI is editing a work, it asks first.

## 2. The steps in the start window

1. **Which AI app do you want to use?** [Claude], [ChatGPT], [Both]. The last choice is kept in `startApp` of `settings.json` and preselected next time. An app that is not on this computer is dimmed, with a link to get it.
2. **Registration.** If `aic` is not registered in that app, [Connect] appears. It runs `aic setup` and then says to quit the app and open it again. It registers only when the person presses the button. Whether it worked is decided by reading the settings again, not by the exit code.
3. **Which chat do you want to use?** Whichever is chosen, the line to send is always there with [Copy].
   - **A new chat.** The app opens a new chat with that line filled in. The person presses send.
   - **A chat that is open now.** Shows the chats that opened a work with the AIC tools and can be reached now, by name and work. Clicking one makes AIC put the first message into that chat (section 5). A chat that AIC cannot put it into is marked "Send it yourself". The list follows [the receiving chat](chat-receiver.md).
   - **An earlier chat.** For ChatGPT, it shows the list of Codex chats, and clicking one puts the first message into it (section 5) and opens it in the app. For Claude, the official documents have no list and no address that opens an existing chat, so it says to open that chat by hand.
4. **Waiting for the connection.** The app is connected when its AI calls `start_work`. With one app, the start window itself becomes the work screen. If nothing connects within 60 seconds, it shows what to check (was the message sent, was the app opened again, were the tools allowed) and a button to connect again.
5. **Both.** The button of the second app appears after the first app opened a work, and the second line contains the id of that work and `join_work`. If both started together, each would try to make a new work, and the earlier request would be closed. A discussion starts as before: the person asks an AI for it and presses [Start] on the work screen. If the window was reloaded or opened again while an app is already working and its chat is still open, a [Continue with that chat] button appears. It goes on with that work without starting again. For the second app it appears only when that app is in the same work as the first.

With one app, the start window listens to the events of the core with the name of that app (`/api/events?start=<app>`). So `start_work` from that app sees that a screen is already open and does not open another. If an app that was not picked starts, this window does not become its work screen, so the work screen opens separately. With both, the start window has to stay, so it does not listen, and `start_work` opens the work screen separately.

## 3. The addresses it opens

| What | Address |
| --- | --- |
| Code in the Claude app | `claude://code/new?q=<text>` |
| Chat in the Claude app | `claude://claude.ai/new?q=<text>` |
| Claude Code in a terminal | `claude-cli://open?q=<text>` |
| Codex in the ChatGPT app | `codex://new?prompt=<text>` |
| An earlier Codex chat | `codex://threads/<chat number>` |

1. These addresses were checked in the official documents of both apps on 2026-12-23. A folder can be given too, but then the app shows a confirmation, so none is given.
2. For Claude, it opens Code in the app if AIC is registered in Claude Code, a chat in the app if it is registered only in Claude Desktop, and Code if both. Without the app but with the command, it opens a terminal. If nothing can open it, the person opens the chat.
3. An address contains only the fixed line and a work id. It never contains a connection ID, the name of a work or text from elsewhere.
4. The page sends only the name of the app, a work id and the chosen chat, and the core builds the address (`packages/core/src/launch/address.ts`). A chat number must be a UUID, and the work must exist.

## 4. The core

| Address | What it does |
| --- | --- |
| `GET /api/launch` | Whether the apps are there and registered, the last choice, and the state below |
| `GET /api/launch/state` | For each app, when it called `start_work` and which work it used after that, the open chats, and whether a discussion or an edit is going on. The page reads it often |
| `POST /api/launch/choice` | Remembers the chosen app |
| `POST /api/launch/open` | Opens a new chat (`app`, `document`) |
| `POST /api/launch/send` | Puts the first message into an open chat (`app`, `ref`, `document`) or an earlier Codex chat (`app`, `chat`, `document`). An earlier chat is also opened in the app |
| `POST /api/launch/register` | Registers AIC in that app |
| `GET /api/launch/codex-chats` | Earlier Codex chats. Read only when the person chooses it |

1. **Only the person on this computer** can call them. An AI is refused with `person_only`, and a screen on another computer with `local_only`.
2. The state is separate because finding the apps needs commands. What is read often uses the names of works kept in memory. Works can be in a remote database, so the list of works is read from the storage only when the window opens, when the person clicks, and when an AI used an unknown work. A work renamed while the window is open can therefore show its old name for a while. If the read fails, the core answers with what it knows and reads again next time. Checking the connection ID reads the base storage (usually SQLite in the data folder), as for every request. The window waits when the core answers with an error, and says that AIC is off only after three requests in a row got no answer or were refused.
3. **Finding the apps.** Windows: whether the address scheme is registered. macOS: the applications folders. Linux: `xdg-mime`.
4. **Checking the registration.** It only reads whether the settings file (`.claude.json`, `claude_desktop_config.json`, `config.toml`) has an `aic` entry. `claude mcp get` is not used, because it really starts the registered command. Only the settings for the whole user are read, not those of single folders.
5. **The list of Codex chats.** It starts `codex app-server` for a moment, reads the list with the official request `thread/list` and stops it. The titles are shown only in the start window on this computer. They are not stored or logged, and not given to AIs or other computers. If the list cannot be read, the window says to open that chat by hand and send the line. The conversation files in `~/.claude` and `~/.codex` are never read directly.
6. With `AIC_NO_BROWSER`, neither the start window nor an AI app is opened. `AIC_APP_DIR` changes the folder of the icon. Both are for tests.

## 5. Putting the first message into the chosen chat

> 2026-12-23. rawdev asked for a way to pick a chat, or a hint to connect the AI to AIC. Having AIC put the message into the chosen chat, so that the person does not have to paste it, was the choice of the AI that designed this.

1. **There is one text.** It says that the person picked this chat in the start window, followed by the line of section 2 (`launchWakeText`). Only a work id is added, never the name of a work, the title of a chat or a connection ID. It can be read on its own, even after `/clear`. It gives no permission, and what the app asks stays as it is.
2. **It goes in once, and only when the person clicks.** It is never put in again by itself. A second click while the first is still waiting waits for the same one. After it went in, clicking the same thing again within one minute adds nothing, even if the chat has called `start_work`. A chat can wake up and call it within a second, so allowing a new one at that point would put a double click in twice. Choosing another work, or clicking after the minute, puts it in again.
3. **Claude Code.** The `aic bridge` of that chat gets it as `launch` in the read that belongs to no work, puts it into the inbox and reports that with `launched`. For a chat with only `aic watch`, that command prints the same text and ends. A connection that knows this notice adds `launch=1`. An older version does not add it, gets nothing, and its chat is marked "Send it yourself". The bridge stops waking a chat when two other notices got no tool call, but this message does not count there. The person may have clicked again, or the app may still be asking whether to allow the tool.
4. **Other notices go first.** If the chat has not yet taken a turn in a discussion or a notice from the question box, this one waits. The same goes for a Codex chat, except when no watcher is attached to it: it cannot take that notice, so nothing waits. If it is not in after 6 seconds, the window says that AIC will put it in later.
5. **When it is dropped.** It is dropped after 10 minutes. If the chat calls `start_work` before the message went in, the chat has already started, so the message is not put in and the screen says that the chat started. Calls of other tools may belong to earlier work, so they do not count. It is only in memory, so it is gone when the core stops.
6. **Codex.** For an open chat and an earlier one, the core puts it in at once, unless another notice goes first, with `codex queue`. It is the same code that puts in the notices of the screen, and it does not touch the records of the watcher. If it surely was not sent, the window asks the person to send the line. If an error came after sending, it says that the message could end up there twice, so look at that chat first. An error text of Codex can contain the title of a chat, so it is not passed to the window or the log. With `AIC_NO_CODEX_WATCH`, nothing is put in.
7. **How a chat is named.** The window gets a random value (`ref`) made by the core instead of the number of the chat. It changes when the core restarts. A closed chat, a value of the other app and a Codex chat that is not in the last list are refused with `launch_chat`, and the window reads the list again.
8. **The line to paste is always below.** It is for when nothing could be put in, or for using another chat.

## 6. What was checked and what was not

- On Windows 11 (22631), an icon made in a temporary folder was run. No console window appeared and the core started (2026-12-23).
- On Windows, rawdev used the start window of an installed AIC and confirmed that the real app opens with the text filled in (2026-12-23). The records of that time show that Claude Code and Codex each called `start_work`. The automatic tests replace the function that opens the apps, so they do not cover this.
- A real, idle Claude Code chat (2.1.355) was chosen. It woke up within one or two seconds (about 1 and about 2 seconds in two tries) and called `start_work` (2026-12-23, temporary core). This was not checked inside a window of the Claude desktop app.
- Whether the message arrives in a real Codex chat was not checked. The tests use a fake codex.
- On macOS and Linux, only the contents of the files were checked. The icon was not clicked on such a computer.
