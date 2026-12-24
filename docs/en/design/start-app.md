# The manager window and the desktop icon: turn AIC on, restart it, turn it off

> English translation of [the Korean original](../../ko/design/start-app.md). The Korean file is the source.

> 2026-12-24, decided by rawdev: the icon opens a small window that manages AIC, not a window where an AI app is picked. A discussion of several AI chats starts from the first screen of the plugin ([turn-taking](turn-taking.md) section 6). As decided on 2026-12-23, it is a light icon on the desktop, and there is no separate program to install.

When the person double-clicks the AIC icon on the desktop, AIC starts and the manager window opens. The window only says that AIC is on, shows the version, and has [Open the AIC screen], [Restart] and [Turn off]. No AI app or chat is picked there. The icon is optional. Telling the AI "Let's work with AIC" in a chat ([installation and the aic command](install-and-cli.md) section 6) works as before.

## 1. Shape

1. **No new program is included.** The icon runs `aic app`, a command of the installed aic, and the manager window is a page served by the core (`/start.html`). Electron is not used, so there is no extra size, signing or separate update. The icon keeps working after aic is updated through npm. If a core of an older version is still running and has no manager window, the window is not opened, and the page of item 8 says to run `aic stop` and click the icon again.
2. **The window.** On Windows and Linux, with Edge or Chrome, it opens with `--app=<address>` as a window without an address bar. Without them, it opens in the default browser. macOS always uses the default browser. `--app` leaves the address, which carries the connection ID, on the command line of the browser, and another account on a shared Mac could read it with `ps`. If one is already open, another one opens.
3. **Commands.** `aic app` opens the window, `aic app install` makes the icon (running it again gives the same result), and `aic app remove` removes it. If something that AIC did not make is in the same place, it is not overwritten or removed, and the command says so. Each icon carries a mark (`net.aiakiv.aic.start-app`) to tell them apart.
4. **Where the icon goes.**

| Operating system | Icon | What it runs |
| --- | --- | --- |
| Windows | `AIC.lnk` on the desktop | `AIC.lnk` in the data folder, which runs `conhost.exe --headless <node> <aic.js> app` (item 10) |
| macOS | `~/Applications/AIC.app` | A small launch script, with the PATH of the shell that made the icon |
| Linux | `~/.local/share/applications/aic.desktop` | One `Exec` line |

5. **The console window on Windows.** Started with `conhost.exe --headless`, no console window appears. conhost ends with exit code 0 even when it could not start the program, so when the icon is made, a temporary file shows whether Node really ran. If it did not, the icon starts node in a minimized window. wscript (VBScript) is not used, because Windows is going to remove it.
   On macOS, an app started from Finder has no Homebrew, npm or `~/.local/bin` in its PATH, so it would not find the `claude` and `codex` commands. That is why the script contains the PATH. The Windows shortcut is made with `Shell.Application`. `WScript.Shell` turns characters outside the system code page into `?`.
6. **Nothing goes into the Start menu.** The Start menu is under `%APPDATA%`, so an icon made by an AI inside a Microsoft Store app would go to a copy that only that app sees ([installation and the aic command](install-and-cli.md) section 3.1). The desktop is outside AppData. A desktop moved to OneDrive is found by asking the system.
7. **What the icon contains.** The full paths of node and aic.js. `--port` and `--data` are added only when they differ from the defaults. A data folder set with `AIC_HOME` or `XDG_DATA_HOME` is added too, because the icon does not get the variables of the shell. It never contains a connection ID. aic run through npx is in a folder that may soon be removed, so it does not make an icon and points to `npm i -g aicommunicator`. The picture is the same as the favicon of the screen. On Windows and Linux it is `aic.ico` or `aic.png` in the data folder.
8. **When it cannot start.** Started from the icon there is no console, so errors would not be seen. So an error such as a port in use, a refused connection ID or an old Node version is written to `start-app-error.html` in the data folder and opened in the browser. If the data folder cannot be written, the temporary folder is used. Connection IDs are left out. This page appears only after aic.js runs. If the node or aic.js written in the icon is gone (the version folder of Node changed, or AIC was installed again elsewhere), double-clicking shows nothing. Run `aic app install` again then. The command also says this when it makes the icon.
9. **Closing the window leaves AIC on.** [Turn off] in the manager window stops it (section 2).
10. **On Windows, the icon is two shortcuts (2026-12-24).** When a shortcut on the desktop or in the Start menu points to a program, Windows shows that program with the picture of the shortcut, no matter who started it. The first icon pointed straight to `conhost.exe`, so Task Manager showed the AIC picture on dozens of "Console Window Host" rows that Claude, Codex and npx had started. It looked as if many AICs were running, but they belonged to other programs. So the shortcut on the desktop points to a shortcut in the data folder, and that one runs conhost. Windows does not look in the data folder, so the picture does not go to other programs.
    - When the shell saves a shortcut that points to a shortcut, it copies the contents of the second one. So the shortcut is made to point to an empty file that differs only in its extension (`AIC.lnq`), then the name is changed and the `AllowLinkToLink` flag of the shortcut file format (MS-SHLLINK) is turned on. Without the flag, the shell does not start it.
    - If the name could not be changed, or if the data folder is under AppData, the icon points straight to conhost. A file under AppData may go to a copy that only one app sees ([installation and the aic command](install-and-cli.md) section 3.1), and the desktop would not find it. Task Manager then shows the picture as before.
    - An icon made earlier changes when `aic app install` is run again. `aic app remove` removes both. After the data folder is moved or deleted, make the icon again.

| Other ways that were looked at | Why they are not used |
| --- | --- |
| Point straight to node | A console window appears, and on a computer without a Node shortcut in the Start menu, every node gets the AIC picture |
| Write an app ID (AppUserModelID) in the shortcut | The whole program gets that ID, so the picture still goes to it |
| Point to a `.cmd` file | A console window appears for a moment in the taskbar |
| Use a `.url` file | It starts, but the file name of the icon changes, so the old icon would have to be removed and a new one placed |
| Make and include a small program | It is not signed, so security software or a company policy may block it, and it goes against item 1, no new program |

## 2. The manager window

1. **While AIC is on.** It shows "AIC is on", the version and three buttons. A core started from the source shows no version. The window reads the state of the core every 1.5 seconds.
2. **[Open the AIC screen].** Opens the work screen in a normal new window. The connection ID goes along in `sessionStorage` of the browser and is not written in the address.
3. **[Restart].** Restarts AIC in a new process (section 3). Meanwhile it shows "Restarting", and the window comes back by itself when the new core answers. If AIC does not start within 30 seconds, it says so and points to `core.log`. It keeps looking after that and comes back when AIC is on.
4. **[Turn off].** Sends the same request as `aic stop` (`POST /api/stop`), then says that AIC is off and how to turn it on again with the icon.
5. **When it asks first.** While a discussion is running or an AI is editing a work, [Restart] and [Turn off] ask first. The state is read again at the moment of the press.
6. **When AIC goes off by itself.** After three times in a row without an answer, or with a refusal, it says that AIC is off. A core that answers with an error (it could not read the storage) is not off. When AIC is started again from anywhere, the window comes back.

## 3. Restarting

> Design of 2026-12-24. The purpose is that this button brings in a new version that was installed with npm while AIC was on. On Windows, that install can fail, because the running core holds its files. So the order for an update stays: turn off, `npm i -g aicommunicator`, turn on ([installation and the aic command](install-and-cli.md)).

1. **It is a new process.** The restart used when plugins change (`requestRestart`) starts only the core again inside the same process, so it does not read the code of a newly installed aic. `POST /api/restart` is something else.
2. **Order.** The old core first lets go of the storage and the port, then starts the new process and ends at once. The port (the one really opened), the data folder, and `--db`, `--connections`, `--secrets` and `--lan` given at the start are passed on. It is started the same way as `aic start --background`, so that no console window appears on Windows.
3. **Only a core started in the background.** That is a core started by `aic app`, `aic open`, `aic start --background` or the `aic bridge` of a chat app. A core started with `aic start` in a terminal belongs to that terminal, so there is no [Restart] and the request gets 404.
4. **How the window knows that it is back.** It keeps the process number from before the press (`GET /api/process`) and loads itself again when another number answers. So an answer of the old core that is still closing is not taken as "on", and with a new version the files of the window are new too.
5. **If it cannot start.** The reason is at the end of `core.log` in the data folder, both when the new core failed while starting and when the process could not be started.
6. **When things overlap.** Two presses start only one new process. If the old core gets a stop request during the restart, it stops and starts nothing. Between the end of the old core and the first answer of the new one (usually a few seconds), a tool call of an AI makes `aic bridge` wait for the new core instead of starting another one, because the old core makes `start.lock` before it closes and hands it to the new process ([installation and the aic command](install-and-cli.md) section 6.1 item 8). So arguments such as `--db` and `--lan` stay. After `aic stop` there is no process to hand it to, so a core started by a bridge does not have those arguments.

## 4. Opening a new chat in an AI app

The manager window does not use this. "If you need more chats" in the window that starts a discussion does ([turn-taking](turn-taking.md) section 6). AIC opens the app with the text filled in, and the person presses send.

| What | Address |
| --- | --- |
| Code in the Claude app | `claude://code/new?q=<text>` |
| Claude Code in a terminal | `claude-cli://open?q=<text>` |
| Codex in the ChatGPT app | `codex://new?prompt=<text>` |

1. These addresses were checked in the official documents of both apps on 2026-12-23. A folder could be given too, but then the app shows a confirmation, so it is not given.
2. For Claude, it opens Code in the app. It does not open an ordinary chat in the app, because such a chat cannot take part in a discussion, and being registered only in Claude Desktop counts as not registered. With only the command and no app, it is the terminal. If nothing can open it, the person opens a chat by hand.
3. An address contains only the fixed line and the work id. It never contains a connection ID, the name of a work or text from elsewhere. The screen sends only the name of the app and the work id, and the core makes the address (`packages/core/src/launch/address.ts`).
4. **Finding apps.** On Windows it checks whether the address name is registered, on macOS the application folders, and on Linux `xdg-mime`.
5. **Registration.** Whether AIC is registered is read only from the `aic` entry in the settings files (`.claude.json`, `config.toml`). `claude mcp get` is not called, because it really starts the registered command. Only the settings of the whole account are read, not those of each folder. [Connect] runs `aic setup claude-code` or `aic setup codex`, and whether it worked is decided by reading the settings again, not by the exit code. It registers only when the person presses the button.

## 5. Core

| Address | What it does |
| --- | --- |
| `GET /api/launch/state` | `{ now, version, restart, busy: { discussion, writing } }`. The manager window reads it often. It does not look for apps. `restart` says whether a restart is possible |
| `POST /api/restart` | Restarts in a new process (section 3). Only a core started in the background accepts it |
| `GET /api/launch` | Whether each app exists, whether AIC is registered in it, and how it opens. It has to run commands, so it is slow |
| `POST /api/launch/open` | Opens a new chat (`app`, `document`). If it cannot, `line` has the text to paste |
| `POST /api/launch/register` | Registers AIC in that app |

1. **Only the person on this computer** can call these. `/api/launch` refuses an AI with `person_only` and a screen on another computer with `local_only`. `/api/restart` has the same checks as `/api/stop`.
2. With `AIC_NO_BROWSER`, neither the manager window nor an AI app is opened. `AIC_APP_DIR` changes the folder for the icon. Both are used by the tests.

## 6. What was checked and what was not

- Which shortcut Windows takes the picture from was checked by asking a part of the shell that Task Manager also contains (`StartMenuCacheAndAppResolver`, 2026-12-24, Windows 11 22631). For `conhost.exe` the answer was the old AIC icon on the desktop. For a test program it was the shortcut when that pointed straight to the program, and "none" with the new shape. On the screen of Task Manager too, only the test program of the old shape had the AIC picture, and the one of the new shape did not. The answer changes a few seconds after a shortcut is placed.
- An automatic test opens the new icon through the shell and checks that the command starts and gets its arguments. Windows 10 was not tried.
- On Windows 11 (22631), an icon made in a temporary folder was run. No console window appeared and the core started (2026-12-23).
- Opening the screen, restarting and turning off were checked in the manager window with a temporary core started from the source and Edge without a visible window (2026-12-24, Windows). The restarted core had a new process number and kept the port and `--db`. When its port was taken, the reason was in `core.log`.
- Two things were not seen on a real screen: [Restart] starting a new version after it was installed with npm, and that no console window appears during a restart.
- On Windows, rawdev confirmed that these addresses open the real app with the text filled in (2026-12-23, from the earlier start window). The automatic tests replace the function that opens the apps, so they do not cover this.
- For macOS and Linux, only the contents of the generated files were checked. The icon was not clicked on those computers.
