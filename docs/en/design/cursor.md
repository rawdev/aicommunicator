# Cursor: who is editing now

> English translation of [the Korean original](../../ko/design/cursor.md). The Korean file is the source.

The cursor is the device that decides, for each work, the one side that is editing the concept right now. When the AI has the cursor, the person waits until the AI finishes (the screen is read only). When the person has the cursor, the AI's edits wait. The AI does not need to know each thing the person does on the screen. Things are brought in line once, when the cursor changes hands. Three parties use the cursor. The person on the host screen looks at the band and clicks [Take back]. The AI takes the cursor as it edits through MCP tools and gives it back with `done`. The core keeps the cursor's state in memory and blocks or passes the writes that need the cursor. Plugins do not handle the cursor directly. They learn that the screen is read only through `capabilities().edit`, which the host gives them.

Since 2026-12-01, the cursor is held per AI conversation (MCP connection), not per AI participant. This document describes the current behavior, including that. Switching itself is also covered in [instances-and-switching.md](instances-and-switching.md), and the band and the waiting box on the screen in [host-screen.md](host-screen.md).

## 1. Why there is a cursor

- At first, the person and the AI each edited in their own history, and every time the person switched to another screen, AIC waited for the AI's confirmation. A switch the person clicked took 8 seconds on SQLite and 16 seconds on a remote database, and most of that was the time spent waking the AI and getting its answer. Because the same problem came up several times, rawdev decided on 2026-11-22 that "the cursor decides who is editing".
- The cursor is a device for deciding turns, not for protecting data. The base revision check for each request (`STALE_BASE`) and the conflict rules (`CONFLICT`) remain as they were, separate from the cursor.

## 2. State

1. **What is kept.** For each work, the side holding the cursor and when it took it. At first the person has it. There is only one person side. Even if the person has several screens open, they are all one side.
2. **It is kept only in memory.** The cursor is only the current state, not a record, so like the AI's activity it is kept only in the core's memory and is not saved. When the core restarts, the cursor of every work starts with the person (in reply to rawdev's 2026-12-01 request "Also reset the cursor when aic starts", we confirmed that it already works this way and added a test, AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83). If the core were run as several processes, each process would have its own, but the core is always used as one (rawdev 2026-12-01 "There is always exactly one core", AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975).
3. **The visible form (`CursorView`).** The form the screen and responses read.

   | Field | Meaning |
   | --- | --- |
   | `holder` | `"human"` or `"ai"` |
   | `participant` | The id of the AI participant holding it. null if the person has it |
   | `since` | When the current holder took it. null if it has never changed hands |
   | `app` | The app name of the holding conversation (`clientInfo.name` of MCP `initialize`). Only when the AI has it over an MCP connection |
   | `label` | The visible name `<app name> (conversation <n>)`. Only for MCP connections |
   | `ip` | The IP of the holding conversation. Only when it is not this computer (loopback) |

4. **Where it is read.** The host reads it from the `cursor` field of `GET /api/documents/:id/instances`, and when the holder changes, a notice of kind `cursor` arrives in the work's notices (SSE). The AI gets it in the `cursor` field of responses refused because of the cursor.

## 3. Turning it on and off

1. `startCore`, called by `aic start` and by `main.ts` in the source, turns the cursor on. Starting with the environment variable `AIC_CURSOR=off` turns it off.
2. Places that build and use only the engine (tests, the plugin development server) have it off. Hundreds of existing tests have the AI and the person editing in turns, so the engine's default is off.
3. When it is off, no write is blocked, and the cursor always appears to be with the person. The AI's `propose_switch` waits for the person's consent as before. This is because there is no way to tell the person that the AI is editing.

## 4. Writes that need the cursor

Only writes that change the concept need the cursor.

| Needs the cursor | Has nothing to do with the cursor |
| --- | --- |
| Plugin operations in `apply_operation` (including the person's edits on the screen) | Memos and the work intent (`apply_operation` containing only `core.memo.*` and `core.intent.set`) |
| `restore` (undo) | All reads (including `read_concept`, `read_changes`, and `refresh` of `read_link`) |
| Switching (the AI's `propose_switch`, a switch the person picks on the screen) | Generation (`begin_generation`, `finish_generation`) |
| Updating and observing external links (`update_representation`, `observe_representation`, except `dry_run` of an update) | Adding and renaming instances |
| The person's undo and redo (Ctrl+Z and Ctrl+Shift+Z on the screen) | Answers to open switch proposals (`answer_switch`, and [Switch], [Keep as is], [Stop waiting] and [Cancel] on the band) |
| | Handling reports (`settle_reports`), adding work files (`add_file`), saving output files (`save_output`, including the save button on the screen) |
| | Deleting and restoring screens, screen groups, moving to archived work (all done only by the person) |

- An `apply_operation` with mixed operations needs the cursor if it has even one plugin operation.
- Sending to an external link (`send_artifact`) is listed as a write that needs the cursor in the design (032 section 33 item 2) and in the GUIDE. But the current code (`Links.send` checks only the editing instance through `editingLink` and does not call `requireCursor`) does not check the cursor on the first send. It checks the cursor only when the same request id is sent again (`Links.again`). Which of the design and the code is right still needs to be confirmed.
- Memos and the work intent are left out so that the person can write down thoughts even while the AI is working. The band on the screen also says "Memos can be used even now".
- While the AI holds the cursor, the host blocks the person from adding work files on the screen ("Files are not added while the AI is working"). This is the behavior of the host screen, not a core rule.

## 5. The order in which the core checks writes

When a write that needs the cursor arrives, the core (`Engine.requireCursor`) checks the following, in this order, inside that request's storage transaction.

1. If the cursor is off, the request passes.
2. **A request from the person.** If the AI does not have the cursor, it passes. If the AI has it, it is refused with `INVALID_STATE`, reason `cursor_with_ai` (section 6).
3. **A request from the AI, from a conversation that must read again.** If the person took the cursor and this conversation has not read again since, it is refused with `INVALID_STATE`, reason `cursor_taken` (section 9).
4. **A request from the AI while another conversation holds it.** If another AI conversation holds the cursor and that conversation's MCP connection is still open to the core, it is refused with `INVALID_STATE`, reason `cursor_with_other_ai` (section 10).
5. If none of these apply, this conversation takes the cursor. If it already holds it, nothing changes.

- None of the three refusals saves anything. The response carries the current editing instance (`editing`) and `cursor`.
- The cursor changes hands at the moment this check passes. So a request refused for another reason after the check still takes the cursor. This is because the AI will fix it and send it again.
- A request sent again with the same request id gets its saved original response before this check.

## 6. Moving to the AI and refusing the person's requests

1. **It moves to the AI.** When the AI sends a write that needs the cursor, the cursor moves to that AI conversation. This is because it is work the person asked for in the chat window. It moves even if the person is editing on the screen. There is no button to hand the cursor to the AI (rawdev 2026-11-22). Whether the AI should write only after the person hands over the cursor will be decided after trying the current method.
2. **The person's requests are refused.** While the AI has the cursor, the person's writes that need the cursor are refused with `cursor_with_ai`. The core's text is `The AI is working. <label> is editing. The cursor comes back when it finishes. To not wait, press [Take back]. To stop the work, stop the AI in the AI chat. Memos can be used even now` (the middle sentence is dropped if there is no name). When the host receives this reason, it shows its own text: "<label> is working. The cursor comes back when it finishes. To not wait, click [Take back]. To stop the work, stop the AI in that AI chat window. Memos can be used even now." When the undo button is refused, it is "Work is in progress, so you cannot undo or redo. Wait for it to finish or click [Take back]."
3. **How to stop the AI is stated separately.** AIC cannot stop the AI's turn, and [Take back] only refuses the AI's next write. So the screen says that to stop the work, stop the AI in the AI chat window (rawdev 2026-11-25).

## 7. Giving it back (`done`)

1. Every MCP tool that takes a work (a tool with a `document` field) has an optional field `done`. There is no separate tool because each extra call the AI makes slows things down by that much (the same reason as for `doing`).
2. The AI writes `done: true` on the request that finishes its concept edits for that turn. If the request was not refused (the response is not an error and not `ok: false`), the cursor goes back to the person after the request is handled. A refused request does not give it back, because the AI will send it again.
3. It may be written on read tools too. The GUIDE says that if the AI could not write it on its last edit, it should call any tool once with `done: true` (`read_changes` works), and that it should also give the cursor back when it ends its turn to wait for the person's answer.
4. It gives the cursor back only when the holding conversation writes it. A cursor held by another conversation of the same AI participant stays as it is. If the conversation does not hold it, nothing happens.

## 8. Giving it back automatically

1. The AI may forget `done`. If there is no request (to any work tool) from the conversation holding the cursor for 5 minutes, the cursor goes back to the person automatically. Each time the holding conversation calls a work tool, the 5 minutes start over.
2. The time can be changed with the environment variable `AIC_CURSOR_IDLE_MS` (milliseconds). With 0, it is never given back automatically.
3. The person did not take it, so if the AI continues its work, it takes the cursor again without reading again.
4. This timer does not keep the core process alive.

## 9. The person taking it back

1. The person can take the cursor back at any time with [Take back] on the screen band. The host API is `POST /api/documents/:id/cursor`, body `{ action: "take" }`. It is state that is not saved, so it does not take a base revision. Only the person participant of that work can do it. Sending it with the AI key gives `PERMISSION_DENIED` ("The person takes the cursor on the screen. The AI gives it back by writing done on its last request"). The response is `{ ok: true, cursor, taken }`, and `taken` is false if the person already had it.
2. After taking it back, the conversation that was holding it, and every AI conversation that has sent a request to that work since the core started, cannot make writes that need the cursor until they read again (`cursor_taken`). If only the holding conversation were blocked, another conversation would take the cursor right away.
3. It is released when that conversation reads again with `read_changes` or `read_concept`. Only the conversation that reads again is released.
4. Without this marker, the AI's next request, continuing its work, would take the cursor back right away. So reading again is the condition.
5. The text of `cursor_taken` is `The person took the cursor. This request changed nothing. Stop what you were doing, read what the person changed with read_changes, then tell the person how far you got. Send again only when the person tells you to continue`. The GUIDE says the same.

## 10. Several AI conversations (2026-12-01)

### 10.1 Why it is split per conversation

Every AI connects to the core as the one participant `ai-1`. `keys.json` in the data folder has only one person key (`human-1`) and one AI key (`ai-1`) (AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975). So when rawdev moved between Claude and Codex while editing the same work, the core saw the two as the same side, one conversation took the cursor held by the other without any check, and their changes got mixed. rawdev decided: "I think it's better to add protection against multi-tasking through the cursor", "Can't you record ip + app + session number in the cursor?", "Build it as is". Splitting participants (a key per chat app, a branch for a new participant in old works, tests for merging two AI branches) is a big job, so it was not done. Only the cursor is split per conversation. The work history stays as one AI line, as now.

### 10.2 How conversations are told apart

1. Claude Code starts `aic bridge` for each conversation and opens a separate MCP connection to the core, and Codex also opens a separate connection for each conversation. So one MCP session number (`Mcp-Session-Id`) is one conversation.
2. Along with the participant, the session number, app name and IP are recorded for the side holding the cursor.
   - The app name is `clientInfo.name` from MCP `initialize`, with control characters removed and cut to 60 characters. If it is empty, it is `AI`.
   - The IP is the address of the request that opened that MCP connection.
3. Whether it is the same conversation is decided only by the participant and the session number. The app name and IP are values for display. The app name is something the app reports about itself, so it is used to keep turns among AIs on this computer and not as a security device.
4. The core accepts connections only on 127.0.0.1, so for now the IP is always the same. So `CursorView` includes `ip` only when it is not loopback.
5. Requests with the AI key that have no session number (host API requests, not MCP) are treated as one conversation per participant.

### 10.3 The visible name

The session number is long and meaningless, so it is not shown. After the core starts, conversations are numbered per app in the order they are first seen, and shown as `<app name> (conversation <n>)`. For example, `Claude Code (conversation 2)`. The number is given when the conversation first sends a request to that work (or takes the cursor). It never goes down while the core is running, and when the session closes, that name is deleted. This name is `label` in `CursorView`, and the "AI working" band on the screen becomes "<label> working". It is also included in the text that refuses the person's requests.

### 10.4 Writes from another conversation

1. When an AI conversation other than the one holding the cursor sends a write that needs the cursor, it is refused with `cursor_with_other_ai` while the holding conversation's connection is still open, and nothing is saved.
2. The text is `Another AI conversation, <label>, is editing this work and holds the cursor. This request changed nothing. Wait until it finishes, or ask the person to press [Take back] on the screen, then send again. Memos can be used even now`.
3. If the person has the cursor or it has been released, the conversation that writes first takes it.
4. `done` gives it back only when the holding conversation writes it (section 7 item 4).

### 10.5 When the cursor is released

| Trigger | Result |
| --- | --- |
| A request with `done: true` from the holding conversation succeeds | It goes back to the person |
| No request from the holding conversation for 5 minutes | It goes back to the person. The AI can take it again without reading again |
| The person's [Take back] | It goes back to the person. Every conversation that sent requests to that work must read again before writing |
| The holding conversation's MCP session is closed in the core | It goes back to the person. No read-again marker is set |

1. **When a session closes.** When the core receives an MCP session close (HTTP DELETE) or when the core ends. This happens when a conversation is closed, when an app reattaches MCP, or when the bridge reconnects. The point is that the same conversation, once reattached, is not blocked by "another conversation is editing".
2. When a session closes, that conversation's records (the list of conversations that sent requests, the read-again marker, the visible name) are deleted too. A closed session cannot send requests again.
3. If the holding conversation's connection is already closed, a write from another conversation is not refused, and that conversation takes the cursor.
4. If the core does not know that a connection was cut, the 5 minutes and [Take back] remain.

### 10.6 aic bridge closes the session when it ends

1. Claude Code and other chat windows start `aic bridge` over standard input/output, and the bridge connects to the core's HTTP MCP. When a chat window closes, it closes standard input first.
2. When standard input ends or is closed, or when it receives the signals `SIGTERM`, `SIGINT` or `SIGHUP`, the bridge closes the core's MCP session (DELETE), closes the connection, and exits. It waits up to 1.5 seconds for the DELETE answer (`END_SESSION_TIMEOUT_MS`). This was chosen so it finishes in time, because the chat window side of the MCP SDK kills the process 2 seconds after closing standard input. If the core is down or does not know the session (404), the failure is ignored.
3. So when a chat window is closed, the cursor held by that conversation goes back to the person right away. Before, the bridge did not notice that input had ended and exited without cleanup, and other conversations had to wait 5 minutes or for the person's [Take back].
4. If the bridge ends in a way it cannot notice, such as a forced kill on Windows, the session is not closed, so the 5 minutes and [Take back] remain.

### 10.7 What was not changed

The person side (all of the person's screens are one side), `AIC_CURSOR=off`, places that build and use only the engine, the list of writes that need the cursor, and the participant in the work history are unchanged.

## 11. The screen

1. **The main screen is read only.** A plugin asks `capabilities()` once when it loads its screen. So when the holder of the cursor changes and no longer matches the edit permission the plugin received, the host reloads the main screen, and gives `edit: false` if the AI has the cursor. At that time, concept screen selection (`conceptSelection`) is also turned off, so picking on the screen and sending selections are not done either. This applies the same way to every plugin without changing any plugin. During the reload, the scroll position and unfolded state go back to the start.
2. **The band.** When the AI has the cursor and there is no open switch proposal, the start of the band below the top bar shows a blinking dot and the bold text "AI working" ("<label> working" if there is a name), followed by "You can edit again when it finishes. To stop the work, stop the AI in the AI chat window. Memos can be used even now." and a [Take back] button. The button's description is "Edit now without waiting for the AI. The AI stops what it was doing and reads again." If there is an open proposal, the proposal's band comes first.
3. **The waiting box.** While the AI has the cursor, a waiting box opens below the band. It shows "Time the AI has worked" (since the cursor went to the AI), the AI's last request (the tool, written in the person's words), and the one line the AI wrote in the `doing` field. If there has been no request from the AI for more than 2 minutes, it shows "No request from the AI for more than 2 minutes. If it seems finished, click [Take back]."
4. **The tip line.** The person is waiting for the AI, so the tip line opens again. Two of the built-in tips are about the cursor ("You can write memos even while the AI is working.", "To edit now without waiting while the AI is working, click [Take back] in the top band.").
5. The screen's [Take back] (가져오기) is looked up with the context `cursor` (`tIn('cursor', '가져오기')`), so that the English dictionary can translate it with a different word from the [Import] (가져오기) for files.

## 12. The AI's instructions

The "Cursor" paragraph of the GUIDE tells the AI three things.

- Only one side edits the concept at a time. When the AI sends a request that edits the concept (plugin operations, restore, propose_switch, and sending, updating and observing external links), the cursor comes to the AI, and meanwhile the person cannot edit or switch on the screen and waits. Memos, the work intent, reads and generation have nothing to do with the cursor.
- When the turn's concept edits are done, write `done: true` on the last request. If that was not possible, call any tool once with `done: true`. If the cursor is not given back, the person's screen stays read only until the person clicks [Take back] or about 5 minutes pass. Also give it back when ending the turn to wait for the person's answer.
- If refused with `cursor_taken`, stop what you were doing, read the person's changes with `read_changes`, and tell the person how far you got. Send again only when the person says to continue.

What to do on receiving `cursor_with_other_ai` is not in the GUIDE separately. The refusal text explains it (wait, or ask the person to click [Take back], then send again).

## 13. What remains and limits

1. The main screen is reloaded when the holder of the cursor changes, so the scroll position and unfolded state go back to the start. To avoid the reload, plugins would need a contract that tells them about edit permission midway.
2. Even while the person is editing on the screen, the cursor moves when an AI request arrives. A method where the AI writes only after the person hands over the cursor, and a method where the AI waits if the person's last edit was recent, will be decided after trying things out.
3. When the cursor changes hands, there is no separate check that the AI has read all of the person's changes. The current merge merges up to the request's base.
4. `answer_switch`, [Stop waiting], and the switch wake-up of `aic watch` remain for cores with the cursor turned off and for proposals left by old cores.
5. Even the same conversation of the same app is treated as a different conversation if its MCP connection is different (reattached). So the session is closed on reattaching, which releases the cursor.
6. It has not yet been tried in a real situation of moving between Claude Code and Codex. The tests used two MCP clients and a real bridge child process (AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83).

## 14. Where the code is

- `packages/core/src/cursor/cursor.ts`: cursor state (`Cursors`), the key that tells conversations apart, visible names, the 5-minute timer (`CURSOR_IDLE_MS`, `cursorIdleMs`), session closing (`closed`).
- `packages/core/src/engine/engine.ts`: the write check (`requireCursor`), the person taking it back (`takeCursorBack`), the on/off value (`cursorOn`).
- `packages/core/src/start.ts`: reads `AIC_CURSOR` and turns it on.
- `packages/core/src/mcp/mcp.ts`: conversation information (`connection`), handling `done` (`releaseCursor`), `touch` on every request.
- `packages/core/src/reads/reads.ts`: reading again in `read_concept` and `read_changes` (`reread`), the `cursor` field of `/instances`.
- `packages/core/src/switch/switch.ts`, `packages/core/src/undo/undo.ts`, `packages/core/src/link/links.ts`: cursor checks for switching, the person's undo, and updating and observing external links (`Links.requireEditing`).
- `packages/core/src/host/server.ts`: `POST /api/documents/:id/cursor`, `cursors.closed` when an MCP session closes, whether a session is open (`connectionOpen`).
- `packages/cli/src/bridge.ts`: closing the session on exit (`endSession`, `END_SESSION_TIMEOUT_MS`).
- `packages/protocol/src/index.ts`: `CursorView`.
- `packages/host-ui/src/host.js`: the band (`renderBand`), the waiting box (`renderWaitBox`), the [Take back] button (`takeCursor`), reloading the main screen.
- Tests: `tests/conformance/cursor.test.ts`, `tests/e2e/cursor.test.ts`, `packages/cli/src/bridge.test.ts`.

## Decision records

- [032 section 33, the cursor](../history/032_common_protocol_detail_design.md) (items 1 to 12)
- [032 section 3.4, switch proposals, answers, commits](../history/032_common_protocol_detail_design.md)
- [032 section 22 item 9, the person's switch is one request](../history/032_common_protocol_detail_design.md)
- [032 section 40, tips](../history/032_common_protocol_detail_design.md)
- [032 section 42, the person's undo and redo](../history/032_common_protocol_detail_design.md)
- [999 section 3.1, multiple plugins and history transactions](../history/999_decisions.md)
- AiAkiv evt_c5cebb7dc0d8432fb755822ed71351e6 (2026-11-22, the cursor concept and the first stage), evt_6e8a17d1eb424d1cac5bfbda4132296e (2026-11-22, the second stage), evt_5345804c57b84947a970c991fd8379d6 (2026-11-22, the rest), evt_4a7b81246f07400ba527847df0fda190 (2026-11-25, the AI's switch), evt_08ba3c564d62477db9c11fdee232825d (2026-11-25, the "AI working" band), evt_55b40fcb04b1476f92ad163faf3e1975 (2026-12-01, review of several AIs), evt_1e5205aacf804655b6ea22b1a6a0cc83 (2026-12-01, splitting per conversation)
