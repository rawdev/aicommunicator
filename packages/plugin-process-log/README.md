# Process Log

Process Log (`aic.process-log`) is a concept screen for writing down, as process memos, what you and the AI decided while working and why. The AI turns the memos you chose to keep into a write-up and makes it an output. If you connected AiAkiv, the write-up is saved to AiAkiv after you confirm it. You connect AiAkiv, log in and choose the save project with the AiAkiv bar at the top of this screen. The design is in section 3 of [aiakiv-process-log.md](../../docs/en/plugins/aiakiv-process-log.md).

This plugin knows nothing about the network or AiAkiv. The connection, the login and sending to AiAkiv are done by the external connection in the core and by the host's own windows. Without an AiAkiv external connection, you can still write memos and make write-ups.

The detailed manual for people and AI is [docs/manual.md](docs/manual.md). A record of real work with it is [samples/design-decisions.json](samples/design-decisions.json). Open them with [설명서] (Manual) and [예제 읽기] (Read sample) in the plugin window of the AIC screen.

## Getting started

The core program loads the built package by itself. In a freshly cloned repository, build it first with `npm run build:plugin`.

1. Ask the AI to make a new work with Process Log, or to add an instance to the work you are on. The AI gives `aic.process-log` to `create_document` or `add_instance`.
2. To save write-ups to AiAkiv, press [Connect AiAkiv] in the bar at the top of the screen (see "AiAkiv bar" below). You can also do this later.
3. When a decision worth keeping comes up, decide with the AI what to keep. The AI writes it as a memo, and you can also write and edit memos on the screen.

## Memos

Write one decision per memo.

| Field | Limit | Meaning |
| --- | --- | --- |
| Title | 200 characters, one line | The name of the memo. It becomes the section name in the write-up |
| Decision | 4,000 characters | What was decided or done |
| Reason | 4,000 characters, optional | Why it was decided that way |
| Code or commands | 20,000 characters, optional | Code or commands to keep with it |

Do not write secrets such as keys, tokens or passwords in memos.

## Screen

- Write a new memo with [+ Memo]. A title and a decision are required.
- Edit the fields with the pencil (✎) button on a memo. Only changed fields are sent, and an emptied reason or code is cleared. Press Enter in the title field or Ctrl+Enter (Cmd+Enter on Mac) in the other fields to save, and Esc to cancel. Each field shows its character count and limit.
- Change the order with ↑ and ↓. Click × twice to remove a memo.
- Click a memo to select it, and Ctrl+click (Cmd+click on Mac) to add more. While memos are selected, a small box appears at the top of the screen. Write what you want to say and press Enter or [Send], and the selected memos and your words go to the AI. Esc clears the selection.
- If code is longer than 6 lines, only the start is shown. Open it with [Show all N lines of code].
- Memos the AI changed that are not final yet get a "New", "Edited" or "Moved" mark. Click "Edited" to see the text before the change.
- Click a section in the output text, and the memo for that section is highlighted.
- This screen does not know which memos were saved to AiAkiv. See saved records on the AiAkiv external connection screen.
- The screen text follows the language of the AIC screen: Korean when you chose Korean, English otherwise. Memos, write-ups and the messages the plugin logic returns are not translated.

## AiAkiv bar

A small bar at the top of the screen shows the AiAkiv connection of this work. The AIC host draws all the windows in this flow outside the plugin screen, so the screen never sees the address, the login address or any token. The buttons work only when you click them.

- **Not connected: [Connect AiAkiv].** If this computer has no AiAkiv connection, AIC first shows its own window with the plugin name, the connection name `aiakiv` and the full address `https://mcp.aiakiv.com/aic`. Only when you press [연결] (Connect) does the core add the connection to `connections.json`, along with the AiAkiv message table (`link/aiakiv-messages.json`). Then the core adds an AiAkiv external connection instance to the work and reads the AiAkiv description. If a login is needed, AIC opens the AiAkiv login in a new window.
- **Login needed: [Log in].** AIC shows a small login window, and its [열기] (Open) button opens the AiAkiv login. When the login ends, the bar changes by itself.
- **Connected: "AiAkiv: <project>" and [Change].** The bar shows the project where write-ups are saved. "Main project" means you did not choose one, so records go to the Main project of the AiAkiv account. [Change] opens AIC's own list of projects that the account can save to. Only you can choose it.
- If the project is set in the connection address or by a key tied to a project, the bar shows "Connected" without [Change].
- **Saved state (0.1.9).** The bar counts the memos by the marks the AI puts after each save: "2 saved, 1 not sent, 1 edited after saving". While some memos are not saved, or were edited after saving, it shows [Save unsent memos to AiAkiv]. That button only sends those memos to the AI with the words "Save these memos to AiAkiv." The AI still makes the write-up, asks you about the cost and sends it.
- **[Log out].** The login belongs to the storage this work is in (a SQLite folder, or a PostgreSQL, MySQL or SQL Server connection), so works in another storage can use another AiAkiv account. While this storage has a login, the bar shows [Log out]. AIC asks first in its own window, then removes the login of this storage only. The connection, the external connection screen and the chosen project stay. The bar then shows "Logged out" and [Log in]. An AIC from before this feature shows no [Log out].
- On an older AIC without this feature, the bar shows only a short note. Make the connection in `connections.json` then, as described in the manual. In a read-only view, the bar tells you to use the main screen.

## Steps to save to AiAkiv

This is the flow in section 2 of the design. The AI reads these steps in the guide (`aiGuide`) it gets when it connects.

1. The AI switches to the Process Log instance and writes memos. While you are not editing the screen, it switches right away without asking (032 section 33, item 11). On a core with the cursor turned off, it switches only after you agree.
2. The AI puts all the memo ids to keep this time in the scope of `begin_generation`, makes the write-up in one go and passes it to `finish_generation`. One output is one save in AiAkiv, so splitting it uses more of the daily save limit.
3. The AI switches to the AiAkiv external connection instance. If there is none, or the login is needed, the AI asks you to press [Connect AiAkiv] or [Log in] in the AiAkiv bar. The AI never asks you for keys or tokens.
4. The AI reads the cost and the description number with `read_link` and asks you whether it may save. Like ak save, it puts a search summary in `options.summary` and the people, products and concepts of the record in `options.entities`, so the AiAkiv record connects to other records (0.1.10).
5. If it is the first record of the work, it uses `send_artifact`. If a representation was already sent, it gives the keys of new memos in the `apply` of `update_representation`.
6. Only after the send succeeded, the AI switches back to the Process Log instance and marks the sent memos with `log.markSent`. Then it goes back to the instance it was working in.

Writing a memo and saving to AiAkiv are two different requests. A memo stays in this AIC work only. When you say "write it down" or "note it in the process log", the AI writes a memo only. When you say "save it to AiAkiv" (or "ak save" while this screen is in use), it does all the steps above. If it is not clear, the AI writes the memo and asks whether to save it to AiAkiv. The AI saves these memos through the AiAkiv external connection, not through an AiAkiv memory tool it may also have.

## Saved marks

Each memo shows where it stands (0.1.9):

- **Saved to AiAkiv** (green outline). Point at it to see the representation id and the time.
- **Edited after saving** (amber outline). The memo was edited after it was saved. Saving it again adds a new record in AiAkiv.
- **Not sent to AiAkiv** (gray outline). Shown only when the work has an AiAkiv external connection screen.

The core does not tell the plugin what was sent (rawdev 2026-12-01, "the core should have as little to do with the flow of a plugin as possible"). The AI writes the mark with `log.markSent` after `send_artifact` or `update_representation` succeeded, and the plugin logic turns it into "edited after saving" when the title, decision, reason or code changes. The mark is not in the generation material, so marking alone does not make a memo "changed" for the next write-up. If the AI forgets to mark, a memo stays "not sent". The record on the AiAkiv external connection screen is the truth, and the AI can fix a wrong mark (`representation: null` clears it).

The write-up is written in the language you use with the AI, even though the guide is in English.

## Operations

| Operation | Input | What it does |
| --- | --- | --- |
| `log.add` | `title`, `decided`, `why` (optional), `code` (optional) | Adds a memo at the end of the list. Ids look like `lg1` and `lg2` |
| `log.update` | `log`, the fields to change | Changes only the fields given. `why` and `code` are cleared by null or empty text |
| `log.edit` | `log`, `field` (`title`, `decided`, `why` or `code`), `edits` (`[{ find, replace, all? }]`) | Changes part of one field by exact find and replace, in order. Without `all`, `find` must match one place. If any `find` does not match, nothing changes. The result has the same checks as `log.update`, and the summary shows only the changed places |
| `log.move` | `log`, `after` | Moves the memo after the `after` memo. `null` means the top. Leaving it out means the end |
| `log.remove` | `log` | Removes the memo |
| `log.markSent` | `logs`, `representation`, `to` (optional, AiAkiv), `at` (optional) | Marks memos as saved after a send succeeded. It sends nothing. `representation: null` clears a wrong mark |

Each input field is checked for its shape and length. An unknown field is rejected with a list of the fields you can use. Order values are integers with gaps between them, so a move usually changes only the memo that moved. Only when there is no gap left are they all numbered again.

A full read by the AI shows each memo's id, place, title and the start of each field. Give a memo id in `scope` to see that whole memo. The `aiGuide` tells the AI to read this screen as text with `read_concept`, because the screen makes no picture and has no `read_content`.

## Tests

```bash
node --import tsx --test packages/plugin-process-log/src/logic.test.ts packages/plugin-process-log/src/screen.test.ts packages/plugin-process-log/src/lang.test.ts
```

`logic.test.ts` runs the operations, checks, reads, generation and selection candidates on the real core engine and the isolated runner. `screen.test.ts` loads the screen script on a fake DOM and clicks buttons and fields against the core's real reads and operations. `lang.test.ts` checks that every English screen text passed to `t()` has a Korean entry in the dictionary in `ui/index.html`, that no entry is unused, and that the `{name}` slots match.
