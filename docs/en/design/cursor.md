# Cursor: who is editing now

> English translation of [the Korean original](../../ko/design/cursor.md). The Korean file is the source.

The cursor is the device that decides, for each work, the one side that is editing the concept right now. The holder is one person, one AI conversation, or nobody (the empty state). While the holder edits, the other sides see a read-only screen, and when they try to write they are refused and a request goes to the holder. The AI does not need to know each thing the person does on the screen. Things are brought in line once, when the cursor changes hands. Three parties use the cursor. The person on the host screen takes it with [Edit] at the top and gives it back with [Done], and takes a cursor held by an AI with [Force take back] on the band. The AI takes the cursor as it edits through MCP tools and gives it back with `done`. The core keeps the cursor's state in memory and blocks or passes the writes that need the cursor. Plugins do not handle the cursor directly. They learn that the screen is read only through `capabilities().edit`, which the host gives them.

Since 2026-12-01, an AI holds the cursor per AI conversation (MCP connection), not per participant. Since 2026-12-06, a person also holds it per participant (connection ID), the cursor starts empty, and the person on this computer can add remote people and AIs as participants (032 section 47). This document describes the current behavior, including that. Switching itself is also covered in [instances-and-switching.md](instances-and-switching.md), and the band and the waiting box on the screen in [host-screen.md](host-screen.md).

## 1. Why there is a cursor

- At first, the person and the AI each edited in their own history, and every time the person switched to another screen, AIC waited for the AI's confirmation. A switch the person clicked took 8 seconds on SQLite and 16 seconds on a remote database, and most of that was the time spent waking the AI and getting its answer. Because the same problem came up several times, rawdev decided on 2026-11-22 that "the cursor decides who is editing".
- The cursor is a device for deciding turns, not for protecting data. The base revision check for each request (`STALE_BASE`) and the conflict rules (`CONFLICT`) remain as they were, separate from the cursor.
- Only one side edits a work at a time. Several people and AIs do not edit one work at the same time. AIC is a tool where a person and an AI talk while looking at the same screen, so while one side edits, the other side must be watching that change (032 section 47 item 1).

## 2. State

1. **What is kept.** For each work, the side holding the cursor, when it took it, and the requests sent to the holder. The holder is one person (participant), one AI conversation (participant and MCP session number), or the empty state. It starts empty. One person with several screens open is still one person.
2. **It is kept only in memory.** The cursor is only the current state, not a record, so like the AI's activity it is kept only in the core's memory and is not saved. When the core restarts, the cursor of every work starts empty (rawdev 2026-12-01 "Also reset the cursor when aic starts", AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83). If the core were run as several processes, each process would have its own, but the core is always used as one (rawdev 2026-12-01 "There is always exactly one core", AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975).
3. **The visible form (`CursorView`).** The form the screen and responses read.

   | Field | Meaning |
   | --- | --- |
   | `holder` | `"human"`, `"ai"`, or `null` for the empty state |
   | `participant` | The id of the participant holding it (person or AI). null when empty |
   | `since` | When the current holder took it. null if it has never changed hands |
   | `name` | The visible name of the person holding it. Only when a person holds it |
   | `requests` | Requests sent to the holder (`CursorRequestView`: `id`, `participant`, `kind`, `name`, `label` for an AI, `at`), in order of arrival. Only when the holding person or the holding AI conversation itself reads it |
   | `requested` | A request the reader sent and is waiting on (`id`, `at`). Only when the requester reads it |
   | `app` | The app name of the holding conversation (`clientInfo.name` of MCP `initialize`). Only when an AI holds it over an MCP connection |
   | `label` | The visible name `<app name> (conversation <n>)`. Only for MCP connections |
   | `ip` | The IP of the holding conversation. Only when it is not this computer (loopback) |

4. **Where it is read.** The host reads the `cursor` and `presence` fields of `GET /api/documents/:id/instances`. When the holder or the requests change, a notice of kind `cursor` arrives in the work's notices (SSE) (its id is the holder's kind, or `empty`), and when the attached participants change, a notice of kind `presence` arrives (section 11). The AI gets it in `cursor` and `presence` of `describe_document`, in the `cursor` and `cursorRequest` fields of responses refused because of the cursor, and in the `cursorRequests` field of the next response to the holding conversation.

## 3. Turning it on and off

1. `startCore`, called by `aic start` and by `main.ts` in the source, turns the cursor on. Starting with the environment variable `AIC_CURSOR=off` turns it off.
2. Places that build and use only the engine (tests, the plugin development server) have it off. Hundreds of existing tests have the AI and the person editing in turns, so the engine's default is off.
3. When it is off, no write is blocked, and the cursor always appears as `{ holder: "human", participant: null, since: null }`. With this form the screen hides the [Edit] button and the attached participant marks. The screen's cursor button requests change nothing (`changed: false`). The AI's `propose_switch` waits for the person's consent as before. This is because there is no way to tell the person that the AI is editing.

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
| | A write in which the person's screen records a result it received from a relay (an `apply_operation` with the `relay` mark, only when that screen called that relay successfully within the last 10 minutes, section 5) |

- An `apply_operation` with mixed operations needs the cursor if it has even one plugin operation. A request has one `relay` mark, so every operation of a marked request counts as a relay result write.
- Sending to an external link (`send_artifact`) is listed as a write that needs the cursor in the design (032 section 33 item 2) and in the GUIDE. But the current code (`Links.send` checks only the editing instance through `editingLink` and does not call `requireCursor`) does not check the cursor on the first send. It checks the cursor only when the same request id is sent again (`Links.again`). Which of the design and the code is right still needs to be confirmed.
- Memos and the work intent are left out so that a person can write down thoughts even while another side is editing. The band on the screen also says "Memos can be used even now".
- While an AI or another person holds the cursor, the host blocks the person from adding work files on the screen ("Files cannot be added while the AI is working", "Files are not added while <name> is editing"). This is the behavior of the host screen, not a core rule.

## 5. The order in which the core checks writes

When a write that needs the cursor arrives, the core (`Engine.requireCursor` and `cursorGate`) checks the following, in this order, inside that request's storage transaction. Whether the writer is a person or an AI is decided by the kind in the work's participant row.

1. If the cursor is off, the request passes.
2. **A request from a person while an AI holds it.** It is refused with `INVALID_STATE`, reason `cursor_with_ai`, and a request is filed with that AI conversation (section 7).
3. **A request from an AI, from a conversation that must read again.** If a person pressed [Force take back] and this conversation has not read again since, it is refused with `cursor_taken` (section 9). No request is filed.
4. **A request from an AI while another conversation holds it.** If another AI conversation holds the cursor and that conversation's MCP connection is still open to the core, it is refused with `cursor_with_other_ai` (section 12). No request is filed.
5. **While another person holds it.** If the holder pressed [Not now] on this side's earlier request, this one time it is refused with `cursor_request_declined` and no request is filed. Otherwise a request is filed with the holder, and it is refused with `cursor_with_person` for an AI and `cursor_with_other_person` for a person (section 6).
6. If none of these apply, this side holds the cursor. If it is empty, it takes it; if it already holds it, nothing changes. Both an AI and a person take an empty cursor at once without asking, because there is no reason for a person to approve giving an empty cursor to an AI (032 section 47 item 2).

- No refusal saves anything. The response carries the current editing instance (`editing`), `cursor` as seen by that side, and the filed request (`cursorRequest`) if one was filed.
- The cursor changes hands at the moment this check passes. So a request refused for another reason after the check still takes an empty cursor, because the writer will fix it and send it again. This is the same for a person and an AI.
- A request sent again with the same request id gets its saved original response before this check.
- **A relay result write (rawdev 2026-12-09).** A write that the person's plugin screen sends with the `relay` mark does not go through this order. The core first checks the mark (it is the person's screen, and the manifest has a relay entry with that name, `relayCauseOf`). Then, if that screen instance of that work called the entry's connection successfully within the last 10 minutes (`RELAY_SEEN_MS`, the same as the time a relay process is left idle), the write is saved without the cursor and the holder does not change. An empty cursor stays empty, and a cursor held by an AI or another person stays with them. The base check is done as before. Without a recent successful call, the write follows the order above even with the mark. The reason is that it is not the person editing the concept but a record of outside data the screen fetched. Before this, each time a screen wrote a lookup's request, claim or failure as an operation, the person took the empty cursor, and the AI could not edit until the person pressed [Done]. The recent success check keeps the mark alone from being a way around the cursor. Only the person's screen puts the mark, so an AI's mark is refused with `person_only` before the cursor is looked at ([relay.md](relay.md) section 2 item 12).

## 6. A cursor held by a person, and requests

1. **A person taking it.** Press [Edit] at the top of the screen, or edit on the screen directly while the cursor is empty. This is the same when there is only the one person on this computer.
2. **A person giving it back.** Not by time, because there can be time spent thinking in the middle of an edit (032 section 47 item 5). It becomes empty or moves in three cases.
   - Pressing [Done]. The cursor becomes empty.
   - Pressing [Allow] on a request. The cursor moves to the side that asked.
   - All of that person's screens (that work's notice connections opened with that person's connection ID) close and are not opened again within 15 seconds. This keeps the cursor while a screen is reloaded. The time can be changed with the environment variable `AIC_CURSOR_SCREEN_GRACE_MS` (milliseconds); with 0, closing screens never gives it back. A person who has never opened a screen on that work (a side that only uses the API) does not give it back by this rule. A cursor that moves by [Allow] to a person whose screens are all closed also waits 15 seconds in the same way.
3. **When another side tries to write.** An AI's write is refused with `cursor_with_person`, and another person's write and [Edit] with `cursor_with_other_person`, and a request is filed with the holder. Nobody takes a person's cursor by force. [Force take back] is also refused with `cursor_with_other_person`.
   - Text to the AI: `Tell your user now, in the chat, that you are waiting for <name> to allow your edit (a request for the cursor was sent to <name>'s screen). <name> is editing this work on the screen and holds the cursor; this request changed nothing. Send again when it is allowed. If you end your turn, the watch of your conversation wakes you when it is allowed; then continue, or call done right away if nothing is left. Memos can be used even now`
   - The instruction to tell the person comes first (rawdev 2026-12-10). When it came after the request sentence and before the watch sentence, Codex ended its turn without telling the person. The GUIDE section "Cursor and switching" has the same rule in one line.
   - The core's text to a person: `<name> is editing this work and holds the cursor. This request changed nothing. A request for the cursor was sent to <name>; the cursor comes to you when <name> allows it. Memos can be used even now`. The screen shows its own text, "<name> is editing. You asked <name> for the cursor, and it comes to you when they allow it. Memos can be used even now".
4. **Requests.** One per side (a participant for a person, a conversation for an AI). If the same side tries again, its first request stays. In order of arrival, the holder's screen shows "<name> requests write access" with [Allow] [Not now]. A request from an AI conversation shows that conversation's visible name. There is no time limit. When the holder changes (giving back, passing on, force take back, automatic release), all requests of that work are deleted.
5. **[Allow].** The cursor moves to the side that asked. For an AI, that conversation holds it, and its next write goes through.
   - **The AI conversation that receives it is woken (rawdev 2026-12-09).** An AI refused with `cursor_with_person` may have ended its turn. Then it holds the cursor without knowing it was allowed, and nobody can edit until the 5-minute automatic release (section 8 item 5). So the watch of the conversation that received the cursor through [Allow] wakes it. The core keeps the wake in memory and carries it in the `cursor` field (`{ request, name, at }`) of the waiting reads (`/api/documents/:id/waiting` and `watch-waiting`). It is deleted when that conversation sends a request to that work (any tool) or when the holder changes.
   - Only the receiving conversation is woken. A Codex conversation's watcher gets it only when its conversation number (`thread`) equals the Codex conversation number of the session that received the cursor. `aic watch` reads without a conversation number (apps like Claude Code), so it gets it only when the receiving session is not Codex and is the only open non-Codex MCP session of that AI connection ID, and it takes it once. When the core cannot tell which watch belongs to the conversation (two or more non-Codex conversations, a Codex conversation whose number is unknown, an AI connection ID that does not use MCP), nobody is woken. Then, as before, the cursor waits for that conversation's next request or the 5-minute release.
   - The wake line (`aic watch`): `<name> allowed your request for the cursor on work <work>, so you now hold the cursor. Continue the change you were asked to make. If nothing is left to do, call any tool of this work with done: true right away so the person can edit. Then <the line to run it again>`. The text put into Codex means the same. The 5-minute rule stays as it is.
6. **[Not now].** The request is deleted. The asking side's next try is refused once with `cursor_request_declined` (`<name> declined the request for the cursor. This request changed nothing. Trying again sends a new request. Memos can be used even now`; for an AI the text starts with `Tell your user now, in the chat, that <name> declined your request for the cursor.`), and a try after that files a new request.
7. **The person who asked.** The band shows "Waiting for <name>" and [Cancel]. [Cancel] withdraws that person's request.

## 7. A cursor held by an AI, and requests

1. **An AI taking it.** When an AI sends a write that needs the cursor, that AI conversation takes it if the cursor is empty. If a person holds it, it becomes a request as in section 6 item 3.
2. **When a person tries to write.** While an AI holds the cursor, a person's writes that need the cursor and [Edit] are refused with `cursor_with_ai`, and a request is filed with that AI conversation. The core's text is `The AI is working. <label> is editing. The cursor comes back when it finishes. A request for the cursor was sent to the AI; it sees the request in its next response and gives the cursor back with done. To not wait, press [Force take back]. To stop the work, stop the AI in the AI chat. Memos can be used even now` (the second sentence is dropped if there is no name). The host shows its own text: "<label> is working. You asked the AI for the cursor; when the AI finishes, the cursor is free and you can edit. To not wait, press [Force take back]. To stop the work, stop the AI in that AI chat. Memos can be used even now". When the undo button is refused, it is "<label> is working, so you cannot undo or redo now. Wait until it finishes, or press [Force take back]".
3. **Carrying the request to the AI.** A filed request is carried once in the next response to that conversation (from any tool that takes a work): the response's `cursorRequests` field (a list of `document`, `participant`, `name`, `at`, `text`) and one line of text, `<name> asked for the cursor on work <work id>. Finish what you are doing and call done, or ask your user.` If the conversation wrote `done` in that request, the cursor was already given back and the request deleted, so nothing is carried. A request carried once is not carried again, but while it waits it stays in `cursor.requests` of that conversation's `describe_document`.
4. **Accepting is `done`.** The AI cannot press buttons, so finishing its work and calling `done` is how it accepts. The cursor becomes empty, and the person who asked takes it with [Edit] or by editing directly. When a person tells the AI in the chat to give it back, the AI also calls `done`.
5. **How to stop the AI is stated separately.** AIC cannot stop the AI's turn, and [Force take back] only refuses the AI's next write. So the screen says that to stop the work, stop the AI in the AI chat window (rawdev 2026-11-25).

## 8. Giving it back (`done`) and giving it back automatically

1. Every MCP tool that takes a work (a tool with a `document` field) has an optional field `done`. There is no separate tool because each extra call the AI makes slows things down by that much (the same reason as for `doing`).
2. The AI writes `done: true` on the request that finishes its concept edits for that turn. If the request was not refused (the response is not an error and not `ok: false`), the cursor becomes empty after the request is handled. A refused request does not give it back, because the AI will send it again.
3. It may be written on read tools too. The GUIDE says that if the AI could not write it on its last edit, it should call any tool once with `done: true` (`read_changes` works), and that it should also give the cursor back when it ends its turn to wait for the person's answer.
4. It gives the cursor back only when the holding conversation writes it. A cursor held by another conversation of the same AI participant stays as it is. If the conversation does not hold it, nothing happens.
5. The AI may forget `done`. If there is no request (to any work tool) from the conversation holding the cursor for 5 minutes, the cursor becomes empty automatically. Each time the holding conversation calls a work tool, the 5 minutes start over. The time can be changed with the environment variable `AIC_CURSOR_IDLE_MS` (milliseconds); with 0, it is never given back automatically. No person took it, so if the AI continues its work, it takes the cursor again without reading again. This timer and the 15-second timer of section 6 item 2 do not keep the core process alive.

## 9. [Force take back]

1. It takes only a cursor held by an AI. Any person participant of that work (a remote person too) can press [Force take back] on the band, because a person must be able to stop AI work at any time. The screen first shows a confirmation box ("Take the cursor back from the AI by force", with two lines: the AI stops what it was doing and writes again only after it reads the changes; who took it back is kept in the core log and in the text sent to the AI), and sends only when [Force take back] is pressed.
2. The host API is `POST /api/documents/:id/cursor`, body `{ action: "take" }`. It is state that is not saved, so it does not take a base revision. Sending it with the AI's connection ID gives `PERMISSION_DENIED` ("The person takes the cursor on the screen. The AI gives it back by writing done on its last request"). The response is `{ ok: true, cursor, taken }`, and `taken` is false if the cursor is empty or the sender already holds it. If another person holds it, it is refused with `cursor_with_other_person` (`... A cursor held by a person is not taken back by force. Press [Edit] to send a request`).
3. The person who took it holds the cursor, and gives it back with [Done] when finished.
4. **Who took it.** One line, `Cursor: <name> (<participant id>) pressed Force take back on work <work id>; <label> had the cursor`, goes to the core log (the output of `aic start`), and `(<name> pressed Force take back)` goes into that AI's `cursor_taken` refusal text. It is not kept in the work history (revisions), because the cursor is state that is not saved (section 2 item 2).
5. After it is taken, the conversation that was holding it, and every AI conversation that has sent a request to that work since the core started, cannot make writes that need the cursor until they read again (`cursor_taken`). If only the holding conversation were blocked, another conversation would take the cursor right away. It is released when that conversation reads again with `read_changes` or `read_concept`. Only the conversation that reads again is released. Without this marker, the AI's next request, continuing its work, would take the cursor again.
6. The text of `cursor_taken` is `The person took the cursor (<name> pressed Force take back). This request changed nothing. Stop what you were doing, read what the person changed with read_changes, then tell the person how far you got. Send again only when the person tells you to continue`. The GUIDE says the same.
7. There is no way for a person to take an AI's cursor at any moment without asking, because with several AIs attached it cuts off the work an AI was doing (032 section 47 item 6-1). The former [Take back] became [Force take back], which goes through a confirmation box.

## 10. The screen's cursor buttons (host API)

These are the `action` values of `POST /api/documents/:id/cursor`. Only a person participant of that work sends them (the AI's connection ID gets `PERMISSION_DENIED`). It is state that is not saved, so no base revision is taken. The response is `{ ok: true, cursor, changed }`, where `changed` says whether anything changed.

| action | Button | What it does |
| --- | --- | --- |
| `take` | [Force take back] | Section 9 |
| `edit` | [Edit] | Takes the cursor if it is empty. If another side holds it, it does not take it; it is refused like a write and a request is filed (the order of section 5) |
| `done` | [Done] | If the sender holds it, makes it empty |
| `allow` | [Allow] | The holder accepts the request `request` (a request id). The side that asked takes it |
| `decline` | [Not now] | The holder declines the request `request` |
| `cancel` | [Cancel] | Withdraws the sender's own request |

- If the request of `allow` or `decline` is not there (already withdrawn, or the holder changed), it is refused with `cursor_request_unknown`. The screen shows "That request is no longer there. Reading the screen again".
- Any other `action` gives `INVALID_INPUT` ("action is take, edit, done, allow, decline or cancel").

## 11. Attached participants

1. **People.** A person is attached if at least one screen receives that work's notices (SSE) with that person's connection ID. The number of screens does not matter (`Presence` in `cursor/presence.ts`).
2. **AIs.** Each conversation that has sent a request to that work since the core started and whose MCP connection is open is one row. Requests with the AI's connection ID that are not MCP have no connection, so they are not included.
3. The holder is included even if it is not attached. People come first in id order, AI conversations in the order first seen. It is kept only in the core's memory.
4. **Form (`PresenceView`).** `participant`, `kind`, `name`, `label` for an AI conversation, `holding` (does it hold the cursor), `self` (is it the reader; for an AI, the same MCP connection), and `doing` (`text`, `at`), the last line the AI wrote in its `doing` field. Addresses and connection IDs are not included.
5. It is in the `presence` field of `GET /api/documents/:id/instances` and `describe_document`. A `presence` notice goes out when a person's first screen opens or last screen closes, and when the holder changes.

## 12. Several AI conversations (2026-12-01)

### 12.1 Why it is split per conversation

Every AI connects to the core as the one participant `ai-1`. `keys.json` in the data folder has only one person's connection ID (`human-1`) and one AI connection ID (`ai-1`) (AiAkiv evt_55b40fcb04b1476f92ad163faf3e1975). So when rawdev moved between Claude and Codex while editing the same work, the core saw the two as the same side, one conversation took the cursor held by the other without any check, and their changes got mixed. rawdev decided: "I think it's better to add protection against multi-tasking through the cursor", "Can't you record ip + app + session number in the cursor?", "Build it as is". At that time splitting participants was considered a big job, and only the cursor was split per conversation. On 2026-12-06 a way to add remote participants came (section 13), but the AI on this computer is still the one `ai-1`, told apart per conversation.

### 12.2 How conversations are told apart

1. Claude Code starts `aic bridge` for each conversation and opens a separate MCP connection to the core, and Codex also opens a separate connection for each conversation. So one MCP session number (`Mcp-Session-Id`) is one conversation.
2. Along with the participant, the session number, app name and IP are recorded for the side holding the cursor.
   - The app name is `clientInfo.name` from MCP `initialize`, with control characters removed and cut to 60 characters. If it is empty, it is `AI`.
   - The IP is the address of the request that opened that MCP connection.
3. Whether it is the same conversation is decided only by the participant and the session number. The app name and IP are values for display. The app name is something the app reports about itself, so it is used to keep turns among AIs on this computer and not as a security device.
4. The core usually accepts connections only on 127.0.0.1, so the IP is always the same. So `CursorView` includes `ip` only when it is not loopback.
5. Requests with the AI's connection ID that have no session number (host API requests, not MCP) are treated as one conversation per participant.

### 12.3 The visible name

The session number is long and meaningless, so it is not shown. After the core starts, conversations are numbered per app in the order they are first seen, and shown as `<app name> (conversation <n>)`. For example, `Claude Code (conversation 2)`. The number is given when the conversation first sends a request to that work (or takes the cursor). It never goes down while the core is running, and when the session closes, that name is deleted. This name is `label` in `CursorView`, and the "AI is working" band on the screen becomes "<label> is working". It is also included in the text that refuses a person's requests and in the request shown to a holding person.

### 12.4 Writes from another conversation

1. When an AI conversation other than the one holding the cursor sends a write that needs the cursor, it is refused with `cursor_with_other_ai` while the holding conversation's connection is still open, and nothing is saved. No request is filed.
2. The text is `Tell your user now, in the chat, that another AI conversation, <label>, is editing this work and holds the cursor, and that they can press [Force take back] on the screen if you should go on now. This request changed nothing. Wait until it finishes, or until the person has taken the cursor back, then send again. Memos can be used even now`. Telling the person comes first, as in section 6 item 3 (rawdev 2026-12-10).
3. If the cursor is empty, the conversation that writes first takes it. If a person holds it, it becomes a request as in section 6 item 3.
4. `done` gives it back only when the holding conversation writes it (section 8 item 4).

### 12.5 When the cursor is released

| Trigger | Result |
| --- | --- |
| A request with `done: true` from the holding conversation succeeds | It becomes empty |
| No request from the holding conversation for 5 minutes | It becomes empty. The AI can take it again without reading again |
| A person's [Force take back] | The person who pressed it holds it. Every conversation that sent requests to that work must read again before writing |
| The holding conversation's MCP session is closed in the core | It becomes empty. No read-again marker is set |
| The holding conversation's participant is removed (section 13) | It becomes empty |

1. **When a session closes.** When the core receives an MCP session close (HTTP DELETE), when the core closes the session because the participant's connection ID was revoked, or when the core ends. This happens when a conversation is closed, when an app reattaches MCP, or when the bridge reconnects. The point is that the same conversation, once reattached, is not blocked by "another conversation is editing".
2. When a session closes, that conversation's records (the list of conversations that sent requests, the read-again marker, the visible name, the requests it sent) are deleted too. A closed session cannot send requests again.
3. If the holding conversation's connection is already closed, a write from another conversation is not refused, and that conversation takes the cursor.
4. If the core does not know that a connection was cut, the 5 minutes and [Force take back] remain.

### 12.6 aic bridge closes the session when it ends

1. Claude Code and other chat windows start `aic bridge` over standard input/output, and the bridge connects to the core's HTTP MCP. When a chat window closes, it closes standard input first.
2. When standard input ends or is closed, or when it receives the signals `SIGTERM`, `SIGINT` or `SIGHUP`, the bridge closes the core's MCP session (DELETE), closes the connection, and exits. It waits up to 1.5 seconds for the DELETE answer (`END_SESSION_TIMEOUT_MS`). This was chosen so it finishes in time, because the chat window side of the MCP SDK kills the process 2 seconds after closing standard input. If the core is down or does not know the session (404), the failure is ignored.
3. So when a chat window is closed, the cursor held by that conversation becomes empty right away. Before, the bridge did not notice that input had ended and exited without cleanup, and other conversations had to wait 5 minutes or for the person's [Take back].
4. If the bridge ends in a way it cannot notice, such as a forced kill on Windows, the session is not closed, so the 5 minutes and [Force take back] remain.

### 12.7 Sent selections are taken per conversation too (2026-12-07)

1. A selection the person sent is taken by the conversation, among those with the same AI connection ID, that reads it first with `read_selection`. Other conversations get only one line saying another conversation already took it. Conversations are told apart by the MCP session, as in section 12.2. rawdev's words: "“고치는 방법(제안) : 먼저 읽은 대화가 맡습니다.” 으로 수정" (change it to the suggested fix: the conversation that reads it first takes it).
2. When the session of the conversation that took it closes in the core (section 12.5 item 1, section 12.6), the next conversation that reads it takes it. Unlike the cursor, it is not released after 5 minutes. Unlike the cursor, a selection does not block writes that do not name it, so it never makes another conversation wait.
3. The details and limits are in [ai-tools.md](ai-tools.md) section 5.6.
4. A conversation that puts a selection id in `selection` of `apply_operation` or `import_data` takes that selection as if it had read it, and a write that names a selection another conversation took is refused with the same line and changes nothing (rawdev 2026-12-09).

## 13. Remote participants (2026-12-06)

1. **Who adds them.** The person on this computer adds people or AIs in the "Participants" section of the settings. There is no way for a worker to attach on their own. AIC is not restarted.
2. **Where it works.** The participants API is accepted only with the connection ID of the person on this computer (`human-1`), over a connection from this computer (loopback), and, when `Host` and `Origin` are present, only when they are this core's `127.0.0.1` or `localhost` address (the same when started with `--lan`) (`participantsRefusal` in `auth/participants.ts`). Connection IDs of remote people and AIs, the AI's connection ID, and other addresses get 403.
3. **API.**

   | Request | What it does |
   | --- | --- |
   | `GET /api/participants` | The list. Each row has `id`, `kind`, `name`, `local` (a default participant), `active` (has a connection ID that is not revoked) |
   | `POST /api/participants` `{ kind, name }` | Adds one and issues its first key. The response has `participant` and `key` |
   | `POST /api/participants/<id>/key` | Revokes all old connection IDs and issues a new one. A removed participant can be used again |
   | `POST /api/participants/<id>/remove` | Revokes all keys. The participant row stays for the record |

   - The id is `remote-<n>`, the next number not used in any open storage. The number of a removed participant is not used again either.
   - The name has control characters turned into spaces, runs of spaces made one, and both ends trimmed, and must then be 1 to 40 characters. Otherwise it is `{ ok: false, error: "INVALID_INPUT" }`. The default participants (`human-1`, `ai-1`) cannot get a new key or be removed. Their keys are in `keys.json` of the data folder.
4. **Connection IDs.** A connection ID is in the response only once and is not written to files or logs. The storage keeps only its hash (`Auth.issue`). The screen shows the connection ID once and drops it when the settings window closes.
5. **Revoking cuts at once.** [New connection ID] and [Remove] close that participant's open notice connections and MCP sessions at once. A notice connection does not send requests again, so without cutting it a screen opened with a revoked connection ID would keep receiving notices. The next request is refused with 401 at the connection ID check.
6. **On removal.** That participant's attached marks, requests and conversation records are deleted at once. A cursor held by that participant's AI conversation becomes empty at once, and a cursor held by that person becomes empty 15 seconds later, as when the screens close. This is the only way to override a cursor held by another person.
7. **Storages.** Participant rows go into the main storage and every open storage, and a storage opened later receives the main storage's rows when it opens. Connection ID hashes are kept only in the main storage (032 section 47.1 item 2).
8. **The work's branch.** When a remote participant first sends a request to an existing work, a branch for that participant is made at the end of the common history (`Engine.joinWork`, 032 section 47.1 item 1). Only `remote-<n>` participants added on the participants screen are let in.
9. **Things done only on this computer (032 section 47 item 9, draft_participant_cursor.md section 2.3).** Anything that touches a path, folder, storage, or installed code on the computer running the core is done only by participants on this computer.
   - **The decision.** A participant on this computer is a default participant (`human-1`, `ai-1`) whose connection comes from this computer (loopback) (`onThisComputer`). A remote participant's connection ID is remote even when it connects from this computer, and a `human-1` or `ai-1` connection ID used from another computer through `--lan` is remote too. HTTP looks at the socket's address, and MCP at the address when the session was opened. A connection with no known address is also remote.
   - **Refusals.** HTTP answers `403 { ok: false, error: "PERMISSION_DENIED", reason: "local_only", summary }`, and MCP tools refuse with the same `error`, `reason` and `summary`.
     - MCP: `add_file`, `set_work_folder`, and `save_output` with `to_folder: true` or `output` (writing an output already saved to the folder). A plain `save_output` works.
     - Participants: `/api/participants` and everything under it (item 2).
     - Plugins: `POST /api/plugins/install`, `/api/plugins/sync`, `/api/plugins/remove`, and [Keep using] for a notice (`POST /api/plugins/advisories/keep`).
     - Storages: `GET /api/folders`, `POST /api/storages` (adding), `/api/storages/test`, `/api/storages/databases`, and `export`, `import`, `open-folder`, `dsn`, `login`, `reopen`, `remove` under `/api/storages/<name>/`.
     - Work folder: `/api/documents/<id>/folder` (reading included) and `resolve`, `export-files`, `open`, `save`, `pick`, `default` under it.
     - Relays: reading the confirmation box (`GET /api/documents/<id>/relay`) and [Connect] (`approve` of `POST .../relay`). Calls to a relay already allowed and [Disconnect] stay open.
     - Things of this computer: `/api/start-guide`, `/api/codex-server`, `/api/stop`, `/api/updates`, `/api/usage-stats`, `/api/process`.
   - **Left out of responses.** Remote callers are not refused here; only the paths of this computer are left out.
     - `/api/home`: `local: false`, no `folder` on storages, and `stop`, `openFolder`, `workFolder`, `pickFolder` in `features` are false. `/api/whoami` also carries `local`.
     - `GET /api/storages`: no `folder` or `login` on storages, and `canAdd: false`.
     - `GET /api/plugins`: `canInstall: false`. In notice lists (the plugin window, `GET /api/plugins/advisories`, the notice that blocked a screen) the question fields are cleared (`question` is false, `pending` and `askSerial` are null).
     - `workFolder` in the result of a start (`/api/starts` and below, `/api/waiting`, `/api/watch-waiting`, and `waiting` of a work).
     - The notice that the work folder changed (MCP `read_changes`, the screen's `/changes`), and the path and `details` in the refusal that the work folder is missing (`folder_missing`).
     - MCP: `work_folder` and each screen's `screen_folder` in `describe_document`, `work_folder` of the start in `list_documents`, `work_folder` in `add_instance`, `full_path` in `save_output` (when a large output is written to the work folder, the response says to get it from the Outputs tab), the `aic watch` command in the MCP instructions and in `start_work`, and the core log file and updates in `start_work`. `start_work` from a remote AI does not open the screen, and `describe_document` and `add_instance` do not set a default folder.
   - **Kept for remote participants.** New works (opening a start, choosing, cancelling), the work list and reading, plugin screens and what they do (operations, saving from the screen, getting work files, external connections, calls to a relay already allowed), picking and sending a selection, memos, the cursor, exporting a work, the plugin list and search, introductions, manuals, and changing the language.
   - **The screen.** When `local` of `/api/home` is false, the settings have only the language section and one line ("Storages, participants and plugin installs are handled on the computer that runs the core."), and the home screen's storage place and [Save a copy], the import button and drop, the AI connection and usage statistics buttons in the top bar, update notices, and the work folder button are hidden. When `canInstall` is false, the plugin window shows "Plugins are installed, updated and removed on the computer that runs the core." instead of [Install] and the `aic plugin sync` line. Hiding is not the protection; the core is. When the core refuses with `local_only`, the screen shows the reason in the chosen language.

## 14. The screen

1. **The top bar.** When a work is open, the top status line has an [Edit] button. It is shown even when there is only the one person on this computer. When the person holds the cursor it becomes [Done]. Its description is "Take the cursor and edit" when empty, "Send a request to whoever holds the cursor" when another side holds it, and "Give the cursor back. Whoever is waiting can edit" when held.
2. **Attached participant marks.** In the same line, before the external connection lights, each participant has a circle with the first letter of its name (for an AI, of the conversation's name). The holder has a thicker border, and an AI holder blinks like the dot of "AI is working" (not with reduced motion). On hover, the name and kind (the reader itself is "You"), the time since it took the cursor, and what the AI wrote it is doing appear. When nobody but this screen's person is there, the marks are hidden.
3. **The main screen is read only.** A plugin asks `capabilities()` once when it loads its screen. So when whether an AI or another person holds the cursor changes and no longer matches the edit permission the plugin received, the host reloads the main screen, and gives `edit: false` if another side holds it. At that time, concept screen selection (`conceptSelection`) is also turned off, so picking on the screen and sending selections are not done either. This applies the same way to every plugin without changing any plugin. During the reload, the scroll position and unfolded state go back to the start.
4. **The band when an AI holds it.** When there is no open switch proposal, the start of the band below the top bar shows a blinking dot and the bold text "AI is working" ("<label> is working" if there is a name), followed by "You can edit again when it finishes. To stop the work, stop the AI in its chat window. You can still write memos." and a [Force take back] button. If this person sent a request, the middle text becomes "You asked for the cursor. The AI sees the request in its next response; when it finishes, the cursor is free and you can edit. To stop the work, stop the AI in the AI chat." If there is an open proposal, the proposal's band comes first.
5. **The band when a person holds it.** When another person holds it, "<name> is editing" and "To edit, press [Edit] to ask <name> for the cursor. Memos can be used even now." appear; after sending a request, "Waiting for <name>" and [Cancel]. When this person holds it and has requests, each request shows "<name> requests write access" with [Allow] [Not now], in order of arrival. With no requests there is no band.
6. **The waiting box.** While an AI holds the cursor, a waiting box opens below the band. It shows "AI working time" (since the cursor went to the AI), the AI's last request (the tool, written in the person's words), and the one line the AI wrote in the `doing` field. If there has been no request from the AI for more than 2 minutes, it shows "The AI has made no request for over 2 minutes. If it seems done, press [Force take back]". It does not open while a person holds it.
7. **The tip line.** The person is waiting for the AI, so the tip line opens again. Two of the built-in tips are about the cursor ("You can write memos even while the AI is working.", "While the AI is working, press [Force take back] in the band at the top to edit now without waiting.").
8. **Notices.** On a `cursor` or `presence` notice, the screen reads `/instances` again.
9. **The participants section.** The settings have a "Participants" section. Each row has the name, the id, the kind ("this computer" for default participants, "removed" for removed ones), and [New connection ID] [Remove] for remote participants, with [+ person] [+ AI] below. After adding or issuing a new connection ID, the connection ID is shown once (a read-only field that selects all on focus). [New connection ID] and [Remove] show a confirmation box first.
10. **Text.** The screen's text uses the Korean original as the key, with English in `lang-en.js`. Before, [Take back] (가져오기) was looked up with the context `cursor` so it could be translated differently from the [Import] for files, but [Force take back] (강제로 가져오기) has only one meaning, so it is looked up without context.
11. **The line saying that you hold the cursor (2026-12-07).** While this person holds the cursor of the open work, one line appears right below the tip line: "You hold the cursor of this work. While you hold it, the AI cannot edit, and the cursor does not pass to the AI by itself. Press [Done] when you finish." It appears in the same place when the tip line is closed. [Done] is filled with the real name of the button in item 1, and the Korean screen shows "지금 이 작업의 커서를 쥐고 있습니다. 쥐고 있는 동안 AI 는 고칠 수 없고, 커서는 저절로 AI 에게 넘어가지 않습니다. 다 고쳤으면 [완료] 를 누르세요." There is no close button. It goes away when this person no longer holds the cursor: given back with [Done], passed with [Allow], or lost when the participant is removed (section 13 item 6). When the request band of item 5 appears too, both stay. A person's cursor is not given back by time (section 6 item 2), and the [Done] of item 1 alone made it hard to notice that you hold it, so rawdev held it from 08:50 to 09:20 without knowing until a write by Codex showed the request band. rawdev's words: "현재 팁보여주는 화면 바로 밑에 현재 편집권를 쥐고 있고 자동으로 ai에게 넘어가지 않는다고 말해주는게 좋을 것 같아" (it would be good to say, right below the tip line, that I hold the edit right now and it does not pass to the AI by itself). The look is in [host-screen.md](host-screen.md) section 5 item 6.

## 15. The AI's instructions

The "Cursor" paragraph of the GUIDE tells the AI five things.

- Only one side edits the concept at a time. When the AI sends a request that edits the concept (plugin operations, restore, propose_switch, and sending, updating and observing external links) while nobody holds the cursor, the cursor comes to the AI, and meanwhile the people on the screen cannot edit the concept or switch screens and wait. Memos, the work intent, reads and generation have nothing to do with the cursor.
- When the turn's concept edits are done, write `done: true` on the last request. If that was not possible, call any tool once with `done: true`. If the cursor is not given back, the screens stay read only until a person presses [Force take back] or about 5 minutes pass. Also give it back when ending the turn to wait for the person's answer.
- If a response has `cursorRequests`, a person asked for the cursor the AI holds. Finish what you are doing and call `done`, or ask your user. `done` is how you agree.
- If refused with `cursor_with_person`, a person on the screen holds the cursor. A request was sent to that person, so tell your user you are waiting for that person to allow it. When it is allowed, the cursor comes to the AI, and the conversation's watch (`aic watch` or the Codex watcher), if it runs, wakes it. Do not leave a cursor received this way unused: continue the change, or if nothing is left, call any tool with `done: true` right away (rawdev 2026-12-09). With `cursor_request_declined`, the person said not now; tell your user. A refused request changed nothing.
- If refused with `cursor_taken`, stop what you were doing, read the person's changes with `read_changes`, and tell the person how far you got. Send again only when the person says to continue.

What to do on receiving `cursor_with_other_ai` is not in the GUIDE separately. The refusal text explains it (wait, or ask the person to press [Force take back], then send again). The description of `describe_document` says that `cursor` has the holding person's name or the AI conversation's name, and `presence` the attached participants.

## 16. What remains and limits

1. The main screen is reloaded when the holder of the cursor changes, so the scroll position and unfolded state go back to the start. To avoid the reload, plugins would need a contract that tells them about edit permission midway.
2. When the cursor changes hands, there is no separate check that the receiving side has read all of the previous side's changes. The current merge merges up to the request's base.
3. `answer_switch`, [Stop waiting], and the switch wake-up of `aic watch` remain for cores with the cursor turned off and for proposals left by old cores.
4. Even the same conversation of the same app is treated as a different conversation if its MCP connection is different (reattached). So the session is closed on reattaching, which releases the cursor.
5. It has not yet been tried in a real situation of moving between Claude Code and Codex. The tests used two MCP clients and a real bridge child process (AiAkiv evt_1e5205aacf804655b6ea22b1a6a0cc83).
6. **Remote participants' rights (decided in the security stage).** Things that touch a path, folder, storage, or installed code on this computer are blocked by section 13 item 9. Remote participants can see every work, and reading the work list or the home screen makes a branch in every work read. How to hand connection IDs over safely, connection encryption, and connection ID expiry are not decided either. Other computers connect only when started with `--lan`, as now.
7. The number of a remote participant is looked up only in open storages. If one is added while a storage holding `remote-<n>` is not open, that number can be used again.
8. The 15-second rule for a person applies only to a person who has opened a screen on that work. A person who holds it only through the API gives it back only with [Done], [Allow], or removal.
9. The count of a person's open screens (`screens`) includes the screens of remote people. The relay uses it to check "is a person's screen open".
10. A few plugin manuals (`docs/manual.md` of `packages/plugin-plan`, `packages/plugin-png`, `packages/plugin-process-log`) still say [가져오기] (Take back).
11. **Limits of things done only on this computer.** Remote participants cannot add files. A way to send contents instead of a path is decided later (draft section 2.3 item 5). The AI's instructions (GUIDE) still describe the work folder and `add_file` to a remote AI, and when a remote AI calls those tools the refusal text gives the reason. Starting an external connection was treated as part of a plugin screen and left open to remote participants; once confirmed it adds the manifest's connection to the connection definition file on this computer. Whether its OAuth approval completes in a remote person's browser was not checked. Changing the language is a setting of the whole core but was left open to remote participants. Before the home screen is read, and with an older core that does not send `local`, the screen draws itself as a screen on this computer.
12. **Conversations the [Allow] wake does not reach (rawdev 2026-12-09).** As in section 6 item 5, when the core cannot tell which watch belongs to the conversation, it wakes nobody. With two Claude Code conversations on the same AI connection ID, neither is woken, and the cursor waits for the receiving conversation's next request or 5 minutes. This was chosen so that no other conversation is woken. It goes away when `aic watch` gets a way to say which conversation it belongs to (a conversation number or session).

## 17. Where the code is

- `packages/core/src/cursor/cursor.ts`: cursor state (`Cursors`), the key that tells conversations apart, visible names, the 5-minute timer (`CURSOR_IDLE_MS`, `cursorIdleMs`), the 15-second timer (`CURSOR_SCREEN_GRACE_MS`, `screensClosed`, `screensOpened`), requests (`request`, `allow`, `decline`, `cancelRequest`, `deliver`), the [Allow] wake (`allowed`, `allowedWake`), [Force take back] (`takeBack`), session closing (`closed`), removing a participant (`dropParticipant`).
- `packages/core/src/cursor/presence.ts`: a person's screen count (`Presence`).
- `packages/core/src/auth/participants.ts`: remote participants (`Participants`), the name check (`participantName`), the conditions for the participants API (`participantsRefusal`), whether a participant is on this computer (`onThisComputer`), the `local_only` text (`LOCAL_ONLY_TEXT`), leaving the folder path out of refusals for remote callers (`withoutFolderPath`).
- `packages/core/src/engine/engine.ts`: the write check (`requireCursor`, `cursorGate`), relay result writes (`relayCallSeen` in `apply`), the screen's cursor buttons (`cursorAction`), [Force take back] (`takeCursorBack`, `cursorLog`), attached participants (`presenceRows`), a remote participant's branch (`joinWork`), the on/off value (`cursorOn`).
- `packages/core/src/start.ts`: reads `AIC_CURSOR` and turns it on, and sends `cursorLog` to the core log.
- `packages/core/src/activity/activity.ts`: the conversation that took a sent selection (`claimSelection`, `CLAIMS_KEPT`).
- `packages/core/src/mcp/mcp.ts`: conversation information (`connection`), handling `done` (`releaseCursor`), carrying requests (`cursorRequests`), `touch` on every request, refusals and removals for a remote AI (`local`, `localOnlyError`, `remoteReply`).
- `packages/core/src/reads/reads.ts`: reading again in `read_concept` and `read_changes` (`reread`), the `cursor` and `presence` fields of `/instances` and `describe_document`.
- `packages/core/src/switch/switch.ts`, `packages/core/src/undo/undo.ts`, `packages/core/src/link/links.ts`: cursor checks for switching, the person's undo, and updating and observing external links (`Links.requireEditing`).
- `packages/core/src/host/server.ts`: `POST /api/documents/:id/cursor`, the `cursor` field of the waiting reads and telling the receiving conversation apart (`cursorOwner`), the participants API (`handleParticipants`), cutting connections when a connection ID is revoked (`cutConnections`), the attached mark from notice connections, `cursors.closed` when an MCP session closes, whether a session is open (`connectionOpen`), refusals and removals for remote callers (`localCaller`, `localOnly`, `startFor`, `remoteAdvisory`, `forRemote`).
- `packages/core/src/store/routing.ts`: participants of every open storage (`allParticipants`), revoking connection IDs (`revokeKeysOf`), participants with connection IDs (`keyedParticipants`).
- `packages/cli/src/watch.ts`, `packages/cli/src/watch-codex.ts`: the [Allow] wake lines (`cursorWakeLine`, the `cursor` case of `codexWakeMessage`).
- `packages/core/src/link/relay.ts`: the screen's recent successful calls (`callSeen`, `RELAY_SEEN_MS`).
- `packages/cli/src/bridge.ts`: closing the session on exit (`endSession`, `END_SESSION_TIMEOUT_MS`).
- `packages/protocol/src/index.ts`: `CursorView`, `CursorRequestView`, `PresenceView`, `WaitingCursor`.
- `packages/host-ui/src/host.js`: the top bar button and marks (`renderCursorTop`), the line saying that you hold the cursor (`renderCursorNote`), the band (`renderBand`, `personBandParts`), the waiting box (`renderWaitBox`), [Force take back] (`takeCursor`), the cursor buttons (`sendCursorAction`), the participants section (`participantsView`), reloading the main screen, hiding things on a remote screen (`localScreen`, `applyLocalScreen`).
- Tests: `tests/conformance/cursor.test.ts`, `tests/conformance/cursor-people.test.ts`, `tests/e2e/cursor.test.ts`, `tests/e2e/participants.test.ts`, `tests/e2e/local-only.test.ts` (things done only on this computer), `tests/e2e/host-lang.test.ts` (screen text), `tests/e2e/selection-claim.test.ts` (the conversation that takes a sent selection), `packages/cli/src/bridge.test.ts`, `tests/browser/tips.check.mjs` (the line saying that you hold the cursor), `packages/cli/src/watch.test.ts` (the [Allow] wake), `tests/conformance/relay.test.ts` (relay result writes).

## Decision records

- [032 section 33, the cursor](../history/032_common_protocol_detail_design.md) (items 1 to 12)
- [032 section 47, a cursor that tells participants apart](../history/032_common_protocol_detail_design.md) and section 47.1 (decided during implementation), [draft_participant_cursor.md](../history/draft_participant_cursor.md)
- [032 section 3.4, switch proposals, answers, commits](../history/032_common_protocol_detail_design.md)
- [032 section 22 item 9, the person's switch is one request](../history/032_common_protocol_detail_design.md)
- [032 section 40, tips](../history/032_common_protocol_detail_design.md)
- [032 section 42, the person's undo and redo](../history/032_common_protocol_detail_design.md)
- [999 section 3.1, multiple plugins and history transactions](../history/999_decisions.md)
- AiAkiv evt_c5cebb7dc0d8432fb755822ed71351e6 (2026-11-22, the cursor concept and the first stage), evt_6e8a17d1eb424d1cac5bfbda4132296e (2026-11-22, the second stage), evt_5345804c57b84947a970c991fd8379d6 (2026-11-22, the rest), evt_4a7b81246f07400ba527847df0fda190 (2026-11-25, the AI's switch), evt_08ba3c564d62477db9c11fdee232825d (2026-11-25, the "AI working" band), evt_55b40fcb04b1476f92ad163faf3e1975 (2026-12-01, review of several AIs), evt_1e5205aacf804655b6ea22b1a6a0cc83 (2026-12-01, splitting per conversation), evt_34d1d9c078a1475d842b8a33b475ad1f (2026-12-06, only one side edits a work)
