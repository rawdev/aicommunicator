# Opening a new chat in an AI app

> English translation of [the Korean original](../../ko/design/new-chat.md). The Korean file is the source.

> The desktop icon and the manager window that this document used to describe were taken out on 2026-12-25, before they were published, by a decision of rawdev ("take it all out"). AIC starts by itself when an AI chat uses it, the AI fills in the settings of a discussion, and one AIC serves all chats and works, while the icon needs its own code for every operating system. To open the screen, ask the AI or run `aic open`. `aic status` tells whether AIC is running, and `aic stop` turns it off. After that, the next use of AIC in a chat starts it again ([installation and the aic command](install-and-cli.md) sections 4 and 6). A core that was started with options such as `--db` or `--lan` is the exception: after stopping it, run `aic start` again with the same options (section 6.1 item 1 of the same document).

"If you need more chats" in the window that starts a discussion uses this ([turn-taking](turn-taking.md) section 6). AIC opens the app with the text filled in, and the person presses send.

## 1. How it opens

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

## 2. Core

| Address | What it does |
| --- | --- |
| `GET /api/launch` | Whether each app exists, whether AIC is registered in it, and how it opens. It has to run commands, so it is slow |
| `POST /api/launch/open` | Opens a new chat (`app`, `document`). If it cannot, `line` has the text to paste |
| `POST /api/launch/register` | Registers AIC in that app |

1. **Only the person on this computer** can call these. An AI is refused with `person_only` and a screen on another computer with `local_only`.
2. With `AIC_NO_BROWSER`, no AI app is opened. The tests use it.

## 3. What was checked and what was not

- On Windows, rawdev confirmed that these addresses open the real app with the text filled in (2026-12-23, from a start window that no longer exists). The automatic tests replace the function that opens the apps, so they do not cover this.
- There is no record that opening the real apps was checked on macOS or Linux.
