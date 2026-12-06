# Draft design for a cursor that tells participants apart

> English translation of [the Korean original](../../ko/history/draft_participant_cursor.md). The Korean file is the source.

Status: decided (2026-12-06), not built yet. The person's cursor rules (section 3) were decided again the same day, from a 1-minute automatic release to [Edit] and requests. What was decided is in section 7 and in 032 section 47. design/cursor.md will be updated after it is built. This text remains as the record of the reasons.

## 0. Summary

- **Goal.** The cursor tells each person and each AI apart, and the screen shows "who is editing now" and "who is attached to this work".
- **What stays.** Only one side edits a work at a time (rawdev 2026-12-06, AiAkiv evt_34d1d9c078a1475d842b8a33b475ad1f). There is one cursor per work, and one screen being edited per work. Memos and the work intent, reads, and generation have nothing to do with the cursor.
- **What changes.**
  - People also hold the cursor one by one, as AI conversations do. A person is told apart by key (participant).
  - The person and the AI on this PC are attached by default, as now. Remote people and AIs get an id and a key that the person on this PC issues and removes on the screen. There is no need to restart (section 2.1).
  - A new "empty cursor" state appears, in which nobody is editing.
  - The top of the screen shows the participants attached to this work as small marks, and the side holding the cursor stands out.
- **What is not done this time (stage 2, security).** Handing a key safely to a person on another computer, encrypting the connection (https), and a screen that revokes keys per person. Still, the structure of stage 1 assumes there are several keys.
- **With one person, it must behave exactly as now.** The only change is the small marks at the top.

## 1. Now

1. **Participants and keys.** `keys.json` has one person key (`human-1`) and one AI key (`ai-1`). The participant table (`participants`) can hold many, and most of the core code tells people and AIs apart by kind (`kind`), not by id. Only `auth/auth.ts` and `start.ts` hard-code ids. Some places assume "there is one person", such as `inUse` in `files/files.ts`, which picks the first person.
2. **The cursor.** The holder (`holder`) is an AI conversation (participant and MCP session number), or the person if it is empty. There is only one person side. Even if the person opens several screens, they are the same side (cursor.md section 2).
3. **What is shown.** When the AI holds it, the top band shows "<name> working" and [Take back]. When the person holds it, nothing is shown. Which AI conversations and screens are attached to this work is shown nowhere.
4. **The record.** Each revision keeps the participant and the tool name (`tool`, the `clientInfo` name and version of MCP `initialize`). So what Claude and what Codex edited is already told apart by app name in the record. Two conversations of the same app are not told apart.

## 2. Who counts as one

| Side | Unit that counts as one | Reason |
| --- | --- | --- |
| Person | Key (participant). `human-1`, and one for each allowed remote person | One person with several tabs open must still be one person. If tabs or connections were the unit, a person would block themselves. To keep in the record who edited, participants must differ |
| AI | Conversation (MCP session number) under a key (participant). `ai-1`, and one for each allowed remote AI | The AI on this PC is the one `ai-1`, as decided on 12-01, and is split by conversation. A remote AI is someone else's AI, so it gets its own participant |

### 2.1 How participants are decided (rawdev 2026-12-06)

1. **The person and the AI on this PC are attached by default, as now.** `human-1`, `ai-1`, and the keys in `keys.json` stay as they are.
2. **Remote participants are issued on the screen by the person on this PC.** There is no way for a worker to sign up or attach on their own. They are issued while AIC is running, and there is no need to restart (rawdev 2026-12-06).
   - Only the person on this PC (`human-1`) can issue them, on a screen opened on this PC. An issue request that comes with a remote person's key, or from an address that is not this PC, is rejected. An AI key cannot do it either.
   - The place on the screen is not the work screen but the "Participants" section in the settings menu. It has only the list, [Add person], [Add AI], [New key], and [Remove].
   - When adding, the person enters the kind (person or AI) and a visible name. AIC picks the id (for example `remote-1`) and uses it as the participant id kept in the record. The id is what tells participants apart, so the participant stays the same even if the name changes.
3. **The key is shown on the screen only once, when it is issued.** The storage keeps only the key's hash, as now (`Auth.issue`). The key is not written to a file and not printed in logs.
   - The person on this PC hands the id and key to the remote participant. How to hand them over safely and how to encrypt the connection are decided in stage 2 (security).
   - If the key is lost, [New key] issues it again. The old key is revoked on the spot.
4. **Removing means revoking the keys.** [Remove] revokes all of that participant's keys, and the attached connections are rejected from the next request on. The participant row is not deleted, because the record must keep who edited.
5. **A key can be used until it is revoked.** It stays after AIC restarts. Whether to add an expiry is decided in stage 2 (security).
6. Remote participants normally come in only from addresses other than this PC, but stage 1 does not block by address. As now, other computers can attach only when started with `--lan`.
7. To confirm before building: the participant and key tables exist per storage, so for a person who uses several storages, it must be decided which storage's participant a remote participant is.

### 2.2 The branch of a new participant

When a new participant sends its first request to an existing work, that participant needs a branch. This is the part postponed as "a big job" on 12-01. Before building, confirm when the engine makes a branch for a new participant. If it does not, make the branch from the common end on the first request.

### 2.3 Things done only on this PC

Anything that touches a path, folder, storage, or installed code on the PC running the core is done only by participants on this PC (rawdev 2026-12-06). Today's tools and screens assume the AI and the person are both on this PC, so opening them to remote participants would let them read this PC's files. For a remote person it is also confusing whether something is on their own PC or the core's PC.

1. **A participant on this PC.** A default participant (`human-1`, `ai-1`) whose connection comes from this PC (loopback). If either is not true, the participant is remote.
2. **Blocked for remote participants.**
   - MCP tools: `add_file` and `set_work_folder`, which take paths, and writing to the folder in `save_output` (`to_folder`).
   - Screen: setting the work folder and the folder picker, opening a folder, and any field that shows or takes a file path on this PC.
   - Screen: adding a new storage, switching or removing storages, moving between storages.
   - Screen: importing a work file, because the import puts files in this PC's work folder (rawdev 2026-12-06 "Do as recommended and push").
   - Screen: installing, updating, and removing plugins, because plugin code runs inside the core and in everyone's browser.
   - Screen: issuing participants (section 2.1, already blocked).
3. **Kept for remote participants.** Making a new work, plugin screens and what they do, picking and telling the AI, memos, reading.
4. **How it is blocked.** The screen hides the buttons and fields. The core refuses the same requests with `local_only`, because hiding them on the screen alone still lets someone call the address directly.
5. If a remote participant needs to add a file, a way to send the file's contents instead of a path is decided later.

## 3. Cursor state and rules

### 3.1 State

| Field | Now | After the change |
| --- | --- | --- |
| Holder | One AI conversation, or null (the person) | One person, one AI conversation, or the empty state |
| At first | The person | The empty state |

A person rarely holds the cursor. When rawdev worked alone, most of the time ended with picking things and telling the AI (2026-12-06). So the cursor is usually empty, and a person holds it only while editing.

### 3.2 Taking

1. A write that needs the cursor (the list in cursor.md section 4, unchanged) goes through at once if the cursor is empty or already held by that side. If it is empty, that side takes it. An AI also takes it at once without asking. There is no reason for a person to approve giving an empty cursor to an AI (rawdev 2026-12-06).
2. **A person.** Takes it with the [Edit] button at the top. Editing directly on the screen while the cursor is empty is the same as pressing [Edit]. While another side holds it, [Edit] does not take it and becomes a request.
3. **A write by an AI.** If another AI conversation holds it, it is rejected with `cursor_with_other_ai`, as now. If a person holds it, it is rejected with `cursor_with_person` and a request is filed (section 3.4).
4. **A write by a person.** If an AI holds it, it is rejected with `cursor_with_ai`, as now, and a request is filed (section 3.5). If another person holds it, it is rejected with `cursor_with_other_person` and a request is filed.

### 3.3 Giving back

1. An AI gives it back as now: `done`, no request for 5 minutes, or the MCP session closing. The cursor becomes empty.
2. A person does not give it back by time, because there can be time spent thinking in the middle of an edit (rawdev 2026-12-06). It is given back when the person presses [Done], accepts a request, or closes all of their screens. So that reloading a screen does not release it, the core waits 15 seconds after the last screen closes.

### 3.4 Requests and accepting

1. When an AI or another person tries to write while a person holds the cursor, the write is rejected and a request is filed automatically. The holder's screen shows "<name> requests write access" with [Allow] [Not now]. Several requests are shown in the order they came. Repeated tries from the same side stay one request.
2. [Allow] passes the cursor to the side that asked. For an AI, that conversation holds it and its next write goes through.
3. [Not now] removes the request, and the side that asked gets `cursor_request_declined` on its next try. A later write attempt after that is a new request.
4. From the rejection, the AI knows a request was filed and tells its user "Waiting for <name> to accept". Once accepted, it writes again.
5. The screen of a person who asked shows "Waiting for <name>" with [Cancel].
6. There is no time limit on a request that gets no answer.

### 3.5 Getting the cursor from an AI

With several AIs attached, a person taking an AI's cursor at any moment cuts off the work that AI was doing. So there are three ways to get the cursor from an AI (rawdev 2026-12-06).

1. **Saying it in the chat.** The person tells that AI to give it back, and the AI calls `done`.
2. **A request.** When a person tries to write or presses [Edit], a request is filed, and the next response to that AI conversation carries "<name> asked for the cursor". The AI finishes what it was doing and calls `done`, or asks its user. An AI cannot press a button, so its accepting is `done`. The screen of the person who asked shows "Waiting for <AI name>" with [Cancel].
3. **Force take back.** While an AI holds it, press [Force take back] in the band. Any attached person can press it, because a person must be able to stop AI work at any time. A confirmation box comes first, and who took it back is kept in the record. After that, the AI conversation must read again before writing (`cursor_taken`, as now). Today's [Take back] becomes this.

A cursor held by another person cannot be force taken. You ask and wait for the holder to accept. If the holder is remote and does not answer, the person on this PC can remove that person in the "Participants" section of the settings. Their keys are revoked, their screens close, and the cursor becomes empty 15 seconds later (section 3.3). There is no separate way to override.

## 4. What is shown

### 4.1 Attached participants

1. **Person.** A person is attached if at least one screen is receiving this work's notices (SSE) with that person's key. The number of tabs is not checked, only whether the person is attached.
2. **AI.** A conversation that has sent a request to this work since the core started and whose MCP connection is open. The cursor already has this list (`seen`) now.
3. It is kept only in the core's memory and not saved (same as the cursor).

### 4.2 The screen

1. The top status line has one small mark per participant (a circle with the first letter of the name). It is the same line as the lights of external connections.
   - The side holding the cursor gets a darker border, and an AI blinks as now.
   - Hovering over a mark shows the name, whether it is a person or an AI, the time since it took the cursor, and for an AI the last request (`doing`). Addresses and keys are not shown.
   - Your own mark gets "You".
2. The current band ("<name> working", the waiting box) stays, and [Take back] becomes [Force take back] (section 3.5). When another person holds the cursor, the same band shows "<name> is editing".
   - An [Edit] button is at the top. When you hold the cursor, it turns into [Done]. It is shown even when you are alone. Pressing it while another side holds the cursor makes a request.
   - Requests appear on the holder's screen (section 3.4), and the person who asked sees a waiting band.
3. If there is only the one person on this PC and no attached AI conversation, the marks are hidden (section 7 item 4).

### 4.3 What the AI sees

1. The `cursor` of `describe_document` and of responses rejected because of the cursor includes the holder's name and kind.
2. The list of attached participants is added to `describe_document`. This is so the AI can know and say that "another person is looking right now".
3. When an AI tries to write while a person holds the cursor, the rejection includes the holder's name and that a request was filed. The AI uses this to tell its user that it is waiting.
4. When a person asks for a cursor held by an AI, the next response to that AI conversation carries the name of the person who asked (section 3.5 item 2).

## 5. Changes to the contract

1. `CursorView`
   - `holder`: `"human"`, `"ai"`, `null` (the empty state)
   - `participant`: the id of the holding participant. Now it is present only for an AI, but it will also be set for a person
   - `name`: the name of the holding person. For an AI, `label` as now
   - `requests`: requests made to the holder (the asking participant, name, time). For a person, sent only to that person's screen; for an AI, carried in the next response to that conversation
   - The rest (`since`, `app`, `label`, `ip`) stays
2. `presence` of `GET /api/documents/:id/instances`: the list of attached participants. Each row has `participant`, `kind`, `name` or `label`, `holding`, and `self`.
3. A `presence` kind is added to the notices (SSE). It is sent when a participant attaches or leaves, and when the cursor changes hands.
4. The rejection reasons `cursor_with_person`, `cursor_with_other_person`, and `cursor_request_declined` are added. They also go into the screen's translation dictionary. A rejection says whether a request was filed.
5. A core with the cursor turned off (`AIC_CURSOR=off`) and places that use only the engine stay as they are.
6. Calls from the screen: take the cursor or ask for it ([Edit]), give it back ([Done]), accept or decline a request, cancel a request, force take back ([Force take back], only while an AI holds it).

## 6. Build order

1. Widen the cursor state to "one person, one AI conversation, the empty state", and make it start empty. With one person, the one thing that changes is that an AI must go through accepting when it tries to write after the person took the cursor. Existing tests that change because of this are updated with the reason written down.
2. The list of attached participants and the `presence` notice.
3. The marks on the screen, the band text, the [Edit] [Done] button, and the request box.
4. Issuing and removing remote participants in the "Participants" section of the screen (section 2.1), and the branch of a new participant (section 2.2).
5. Tests: a scenario where two people and two AI conversations attach to one work and take and give back the cursor in turn. With one person, whether an AI takes an empty cursor at once, and whether it becomes empty again after [Done].

## 7. Decisions (rawdev 2026-12-06)

1. **How to add remote participants.** The person on this PC issues and removes them on the screen, and AIC is not restarted (section 2.1).
2. **How a person gets and gives back the cursor.** With [Edit] at the top to get it and [Done] to give it back. Editing directly while the cursor is empty also gets it. It is not given back by time; accepting a request or closing all of that person's screens also gives it back. It was first set to 1 minute after the last edit, and was changed because there can be time spent thinking in the middle of an edit.
3. **Asking the holder.** When an AI or another person tries to write, a request is filed, and the cursor passes when the holder accepts. Nobody takes a cursor held by another person by force.
4. **Marks when alone.** If there is only the one person on this PC and no attached AI conversation, the marks at the top are hidden.
5. **An AI takes an empty cursor at once.** There is no reason for a person to approve it. A person rarely holds the cursor; most of the time ends with picking things and telling the AI (rawdev 2026-12-06).
6. **Getting the cursor from an AI.** Tell it in the chat to give it back, or the request is carried in the AI's next response and the AI calls `done`, or any attached person presses [Force take back]. A person taking it at any moment without asking is not offered, because with several AIs it cuts off the work an AI was doing (rawdev 2026-12-06).
7. **Things done only on this PC.** MCP tools and screens that touch this PC's paths, folders, storages, or plugin installation are used only by participants on this PC. Remote participants do not see them on the screen, and the core refuses them with `local_only`. Making a new work and plugin screens stay available to remote participants (section 2.3).
