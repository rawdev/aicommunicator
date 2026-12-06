# Draft design for a cursor that tells participants apart

> English translation of [the Korean original](../../ko/history/draft_participant_cursor.md). The Korean file is the source.

Status: decided (2026-12-06), not built yet. What was decided is in section 7 and in 032 section 47. design/cursor.md will be updated after it is built. This text remains as the record of the reasons.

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

## 3. Cursor state and rules

### 3.1 State

| Field | Now | After the change |
| --- | --- | --- |
| Holder | One AI conversation, or null (the person) | One person, one AI conversation, or the empty state |
| At first | The person | That person if there is one person. The empty state if there are two or more |

While there is one person, "the empty state" and "that person" mean the same thing, so the current behavior stays.

### 3.2 Taking

1. When a write that needs the cursor arrives (the list in cursor.md section 4 as it is), that side takes the cursor if it is empty or already with that side.
2. **An AI's write.** The AI takes it even if a person holds it (same as now). If another AI conversation holds it, the write is rejected with `cursor_with_other_ai` (same as now).
3. **A person's write.** If an AI holds it, the write is rejected with `cursor_with_ai` (same as now). If another person holds it, the write is rejected with the new reason `cursor_with_other_person`. The rejection text includes the holder's name.

### 3.3 Giving back

1. An AI gives it back as now, with `done`, after 5 minutes without a request, or when the MCP session closes.
2. A person gives it back automatically 1 minute after their last edit (section 7 item 2). With one person this was not needed, so it does not exist now.
3. When an AI gives it back, the cursor goes to the empty state, not to "the person". With one person, the result is the same as now.

### 3.4 [Take back]

1. A person can take it back from an AI at any time (same as now). After that, the AI conversation must read again before writing (`cursor_taken`, same as now).
2. It is not taken from another person. The person waits until the holder's 1 minute passes and the cursor becomes empty (section 7 item 3).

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
2. The current band ("<name> working", [Take back], the waiting box) stays. When another person holds the cursor, the same band shows "<name> is editing".
3. If there is only the one person on this PC and no attached AI conversation, the marks are hidden (section 7 item 4).

### 4.3 What the AI sees

1. The `cursor` of `describe_document` and of responses rejected because of the cursor includes the holder's name and kind.
2. The list of attached participants is added to `describe_document`. This is so the AI can know and say that "another person is looking right now".

## 5. Changes to the contract

1. `CursorView`
   - `holder`: `"human"`, `"ai"`, `null` (the empty state)
   - `participant`: the id of the holding participant. Now it is present only for an AI, but it will also be set for a person
   - `name`: the name of the holding person. For an AI, `label` as now
   - The rest (`since`, `app`, `label`, `ip`) stays
2. `presence` of `GET /api/documents/:id/instances`: the list of attached participants. Each row has `participant`, `kind`, `name` or `label`, `holding`, and `self`.
3. A `presence` kind is added to the notices (SSE). It is sent when a participant attaches or leaves, and when the cursor changes hands.
4. The rejection reason `cursor_with_other_person` is added. It also goes into the screen's translation dictionary.
5. A core with the cursor turned off (`AIC_CURSOR=off`) and places that use only the engine stay as they are.

## 6. Build order

1. Widen the cursor state to "one person, one AI conversation, the empty state". With one person, every existing test must still pass as it is.
2. The list of attached participants and the `presence` notice.
3. The marks on the screen and the band text.
4. Issuing and removing remote participants in the "Participants" section of the screen (section 2.1), and the branch of a new participant (section 2.2).
5. Tests: a scenario where two people and two AI conversations attach to one work and take and give back the cursor in turn. With one person, whether the screen and the responses are the same as now.

## 7. Decisions (rawdev 2026-12-06)

1. **How to add remote participants.** The person on this PC issues and removes them on the screen, and AIC is not restarted (section 2.1).
2. **How a person gives the cursor back.** 1 minute after the person's last edit, it becomes empty automatically. There is no button, because people forget to press "done". With one person, the empty state and that person mean the same thing, so nothing visible changes.
3. **A cursor held by another person.** There is no button to take it. When 1 minute has passed since the holder's last edit and it becomes empty, anyone can write. Until then the screen shows "<name> is editing" and the person waits. People should settle turns by talking, and the screen should not create fights. [Take back] is used, as now, only to take the cursor from an AI.
4. **Marks when alone.** If there is only the one person on this PC and no attached AI conversation, the marks at the top are hidden.
