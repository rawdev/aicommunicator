# aicommunicator detail design: core memo box, task intent, stickers

> English translation of [the Korean original](../../ko/history/029_core_memo_detail_design.md). The Korean file is the source.

- Written: 2026-11-06
- Author: Claude (Opus 5.5)
- Basis: [999](999_decisions.md) sections 2.1 and 3.1. The discussion runs in AiAkiv from evt_263524134ca94bc9a72c3c97c5335423 to evt_612536f7a2bd4a3ba1c496d3d5422e44 (Opus, Astra, rawdev).
- Scope: move memos from the story plugin to the core, add a task intent record, and rebuild the memo display on the story screen as stickers. Moving plugins (switch_instance), broken links between plugins and the impact list are stage 5 work and are not covered here.
- Order: build this before stage 3 (round trip of text output). The current test DB (`data/aic.sqlite`) is emptied and started fresh. Memos from test tasks up to stage 2 are not moved (rawdev 2026-11-06).
- Sol's review (AiAkiv evt_f12f663d55ff4d6891cfb8de879c5a2a, evt_7a79f8a14b7e434793c1b55e98a16c16, [review029_sol](../../../records/reviews/review029_sol.md)) is reflected. This is what gets implemented.

## 1. The current shape and what changes

Today a memo is two records of the story plugin. The body `memo` (prefix `m`, text segments) and the placement `memo_place` (prefix `mp`, the attached target and position) are always created and removed as a pair. When the target is deleted, the plugin removes the placement in the same revision (detachChanges) and turns the mark in the body into plain text (unmarkChanges). The core knows nothing about memos.

| Now | After |
| --- | --- |
| The memo body is a story record | A memo is a core record (no owner). It is the same whichever plugin you work with |
| One placement per memo, always present | A sticker is a story record. It exists only when a person decided it, and one memo can have several |
| Creating a memo also creates a placement | Creating a memo only puts it in the memo box. The AI asks the person whether to place it as a sticker |
| Deleting the target removes the placement and the mark | Nothing is fixed automatically. A deleted target is shown as "Cheolsu (deleted node)", and a sticker has nowhere to be drawn so it is not shown |
| Deleting a memo also deletes the placement | If there are stickers, warn first. Only the memo is deleted, and the stickers remain but are not shown |
| The memo column is on the right of the story screen | The memo box is a column next to the plugin screen on the host screen. The task intent is above it |

## 2. Shape of the records

### 2.1 Core records

A core record has an empty owner. Today there is only the instance record (`p1`). Two more are added.

| type | id | Content | Count |
| --- | --- | --- | --- |
| `memo` | `memo1`, `memo2`, ... | `{ text: CoreSegment[] }` | Many per task |
| `intent` | `intent1` | `{ text: string }` (plain text) | At most one per task |

- `CoreSegment` is either a `string` or `{ ref: RecordId, text: string }`. `text` is the text at the time the mark was written, and it is shown with this text even if the target is deleted. Unlike story's `{ node }` and `{ row }`, it does not split targets by kind. The core does not know what the target is.
- Input is written as now, as `[철수](n1)`. The core reads it with its own parser and stores it as segments. If the display text is empty (`[](n1)`), the core then asks the plugin's `resolveTarget` for the target's name and fills it in. Only this needs the plugin (section 4.1).
- The core's parser reads `\[`, `\]` and `\\` as literal characters. When the core outputs text (AI reading), it escapes the brackets and backslashes of plain text the same way, so text that was read, edited and sent back returns as the same segments. The SDK's `parseMarks` does not know this escaping, so it is not used for core memos, and the story syntax does not change (Sol item 4).
- The target a mark points to must exist at write time. An id that does not exist is rejected with `TARGET_NOT_FOUND`. This is how an id that never existed is told apart from a target deleted later. Core records (memo, intent, instance) cannot be pointed to. The existence check is done on the final candidate state of the request. Writing a mark and deleting its target in the same request is rejected.
- The task intent is plain text. Writing `[철수](n1)` does not make a reference (Astra, evt_f1ec section 3.2).
- The id prefixes `memo` and `intent` are reserved by the core. If a plugin creates a record with these prefixes, it is `PLUGIN_FAILURE`. This check is done not only on the result of `plan` but also on the result of `initialize` during `createDocument`, and where temporary names are replaced by real ids (assignIds).

### 2.2 The story's sticker record

| type | id | Content |
| --- | --- | --- |
| `sticker` | `st1`, `st2`, ... | `{ memo: RecordId, target: RecordId \| null, basis: 'target' \| 'canvas', pos: [number, number] }` |

- This is today's `memo_place` with only the name changed. The meaning of the position (in line-height units from the top right of the target, or as a ratio of the work area) is exactly as in 011 section 5.6, and the story plugin decides it.
- A sticker holds no memo text. The screen asks the core for the text by memo id (section 5.2).
- One memo may have several stickers (one on each of different lines).

## 3. Operations

### 3.1 Core operations

| Operation | Input | What it does |
| --- | --- | --- |
| `core.memo.add` | text | Creates a memo. It can take a temporary name (`as`) |
| `core.memo.update` | memo, text | Edits the text |
| `core.memo.remove` | memo, confirmation | Deletes the memo. If it has stickers, a confirmation is required (section 3.3) |
| `core.intent.set` | text | Writes the task intent. Empty text deletes it. Creates it if there is none |

- The prefix `core.` in names is reserved by the core. If a plugin's describe returns an operation starting with `core.`, the plugin is rejected when it is loaded.
- Core operations are accepted whichever plugin is the current plugin.

### 3.2 Story operations

Remove `memo.add`, `memo.update`, `memo.attach`, `memo.move` and `memo.remove`, and add the following.

| Operation | Input | What it does |
| --- | --- | --- |
| `sticker.add` | memo, target to attach to (optional), position | Creates a sticker |
| `sticker.attach` | sticker, target to attach to (optional), position | Attaches it to another target, or detaches it and puts it in the work area |
| `sticker.move` | sticker, position | Moves it within the same basis |
| `sticker.remove` | sticker | Removes the sticker. The memo stays in the memo box |

- `node.remove`, `row.remove` and `line.remove` do not change stickers or memos. Today's detachChanges is removed, and unmarkChanges looks only at text lines. The current rule that turns marks in text lines into plain text stays (it is a rule of the story body).
- Moving the text of a memo into a fact or a scene is done by sending `line.add` and `core.memo.remove` as one request (section 4).

### 3.3 Deleting a memo that has stickers

- `core.memo.remove` looks for live stickers pointing to that memo in the final candidate state of the request. From the stored index's `refsTo` (filtered to the state the requester sees), it removes the references of records that this request changed, and adds the references taken from the final content of the changed records. So a sticker removed earlier in the same request is not part of the warning. If the same request deletes a memo and attaches a new sticker to that memo, it is rejected by the sticker's existence check (section 4 item 5) (Sol item 2).
- If there is at least one and the input's `confirm` is not the same as that list of sticker ids, it is rejected with `INVALID_STATE` (reason `memo_has_stickers`). The rejection response's `details` holds the sticker list (sticker id, owner instance, attached target). A rejection stores nothing (merge, ids and content are all discarded).
- `confirm` is not `true` but the list of sticker ids received in the warning. If stickers were added or removed after the warning, the list differs and the warning comes again. A person always confirms after seeing the current list (Sol item 6).
- The AI warns the person with that list, and if the person says to delete, it sends the request again with the received list in `confirm`. On a person's screen, pressing the delete button gets the same rejection, a warning dialog opens with that list, and pressing confirm sends that list as `confirm`. If there are no stickers, the memo is deleted without `confirm`.
- The core cannot know whether the confirmation came from a person. It is a guard against mistakes of the same nature as `chosen_by_human`.
- After deletion, the sticker records remain as they are and are not shown on screen. If the memo is brought back with restore, they are shown again. Whether to remove the hidden stickers is decided by the AI and the person (999 section 2.1). When working in the story, the AI receives "n stickers of deleted memos" in its read.

## 4. Handling one request

One `apply_operation` can mix operations of the current plugin with core operations (the seven conditions in Astra evt_f1ec section 4).

1. Retransmission check, base check and merge are the same as now.
2. Operations are computed in order on one candidate state. Operations starting with `core.` are computed by the core's calculator, and the rest by the current plugin's `plan`. Later operations see the results of earlier ones. Temporary names are replaced by real ids once for the whole request. Example: `core.memo.add` (as `$m`) followed by `sticker.add` (memo `$m`).
3. The state passed to the plugin's `plan` does not include core records. The sticker's `memo` field is just an id to the plugin.
4. The execution path decides the owner. Changes from the core calculator have no owner, and changes from a plugin have that instance. If a plugin tries to change a record whose owner is not that instance (a core record or another instance's record), it is `PLUGIN_FAILURE`. This replaces the current "only block the instance type" in `planSteps`.
5. Validation is done on the final candidate state of the request. The core validates core records (does the mark's target exist, is there only one intent), and the plugin's `validate` validates plugin records on the state without core records.
   - References of changed records (forward): the story's `validate` checks that the changed sticker's `target` exists. The sticker's `memo` is not checked by the plugin (since it does not receive core records) but by the core. The core checks whether any of the references from plugin records changed in this request point to a core record.
   - Unchanged records pointing to a deleted target (backward): the story's `validate` currently blocks on all references. This is changed to block only on hard references. An unchanged sticker pointing to a deleted line is not rejected. Unchanged memos and stickers remain even if their target is deleted (section 6, the remaining check from Sol item 1).
6. Storage and index. The core extracts the references of core records (`memo_mark` for each mark segment), and the plugin's `extractRefs` extracts the references of plugin records. The story returns `{to: memo, kind: 'sticker_memo'}` and `{to: target, kind: 'sticker_target'}` from a sticker.
7. Resolution (`resolves`, `take`, `chosenByHuman`) is computed by the core calculator or the plugin, split by the owner of the conflicting record. The rule protecting a person's changes is the same. Content chosen with `take` also changes that record, so it gets the same check as item 5. If the chosen side points to a deleted target, it is rejected, and you resolve it with content that leaves out the broken reference.
8. If it is rejected anywhere, content, ids and merge are all discarded (same as now).

### 4.1 What works without the plugin

The core's memos and intent must be readable and editable even when the current plugin is missing, cannot be loaded, or has a mismatched version (Astra evt_f1ec section 4 condition 6, Sol item 7). Today `Engine.event` calls `pluginOf` before looking at the operations, and `readConcept` also calls `project` first. This is changed.

- A request with only core operations does not load the plugin. `pluginOf` is called only when there is a plugin operation, when there is a mark with empty display text (`[](n1)`), or when merge or resolution deals with plugin records. If the plugin cannot be loaded at that point, it is rejected as now.
- If plugin records come in during the merge of a request with only core operations, validating those records needs the plugin. If the plugin cannot be loaded, the request is rejected (the merge is discarded with it).
- `readMemos` and the intent read do not call the plugin. The memo box column on the host screen is drawn with `readMemos`, so it opens even if `readConcept` fails.
- The plugin's `validate` is not called if no plugin record changed.

## 5. Reads

### 5.1 What the AI reads

- The task intent is put at the very start of `read_concept` (text, the participant who wrote it last, revision). If there is none, the field is not output.
- The core appends a memo section after the plugin's `project`. Without a scope, it outputs the whole memo box. With a scope, it outputs only memos that point to records in that scope and memos of stickers attached in that scope, and for the rest writes only the count. Memos are listed in id order. Each memo lists its id, text and its stickers (sticker id, attached target).
- The plugin tells which records are in scope. Add `records: RecordId[]` (ids of the records this scope showed) to the result of `project` (`ProjectResult`). For a story scene scope, this includes the lines, the nodes and relations that appear, the facts, and the stickers attached to those lines. The core does not read the plugin's `json` (Sol item 5). Without a scope, this field is not used.
- A mark in text has the shape `[철수](n1)`, and if the target was deleted it is written as `[철수](n1, 지워진 node)`. The id is kept so the AI knows what is broken. If it is sent back edited in this exact shape, it is rejected with `TARGET_NOT_FOUND` under the rule in section 6. The AI turns the mark into plain text (`철수`), or edits it after bringing the target back (Sol item 4, rawdev 2026-11-06). On a person's screen it is shown as "Cheolsu (deleted node)" as in 999.
- The story's `project` lists stickers only by memo id and attached target, not text. Stickers of deleted memos are listed separately as "stickers of deleted memos".
- Searching memos by text is not included this time. It will be added when memos grow in number. MCP tools are not added.
- Core operations are listed together in the operation list of `describe_document`.

### 5.2 What the screen reads

The screen currently draws `withOthers` from `readConcept` (the state with common history, my changes, and other participants' non-conflicting changes applied on top). Memos must be read from the same state so that stickers and memos do not go out of step (Sol item 3).

- Add `readMemos(ids?)` to the host connection. It reads from the same state as `withOthers` and returns `{ base, memos }`. `base` is the base revision of that state. Given ids, it returns those memos. Without ids, it returns the whole memo box. Each memo is `{ id, text: CoreSegment[], deleted: boolean, targets: { id, deleted }[], lastEditor }`. A deleted memo comes with only `deleted: true` and its id.
- The screen uses only responses whose `base` is the same as the `base` of the `readConcept` it is drawing now. If they differ, there was a change between them, so it reads again starting from `readConcept`. A late response does not overwrite a newer one.
- The memo box column and the intent on the host screen are drawn with `readMemos` and the intent read (section 4.1). The plugin screen asks for the memos of its own stickers with `readMemos(ids)`. When a change notice (`onChange`) arrives, it asks again.
- When building `withOthers`, the owner of a record to which another participant's change is applied uses the owner that the change carries. Today it is always written as `p1` (reads.ts), which makes a core memo look like a plugin record. So `owner` is added to `PendingChange`. Neither `body` nor the plugin's `project` in `withOthers` is given core records.
- "Last edit" does not use `fieldOwners`, which looks only at common history. It uses the participant of the revision that last changed the memo in that state. For a change not yet merged, it is that participant.

## 6. Soft references

To keep "when the target disappears, show it by name" and "stickers do not fall off automatically" from 999 section 2.1, there must be references that are neither a conflict nor a rejection when their target is deleted. These are called soft references.

- A soft reference is marked in the index (a `soft` column in `ref_index`). The `memo_mark` that the core extracts is always soft. A plugin returns `soft: true` from `extractRefs`. The story's `sticker_memo` and `sticker_target` are soft, and marks in text lines and `parent` stay hard as now.
- The checks when a target is deleted (the two `ref_deleted` places in merge, and the backward check in section 4 item 5) do not treat soft references of unchanged records as conflicts or rejections. Instead they attach the notice `ref_target_removed`.
- The notice is raised by the same function in every case where a target disappears. A request that deletes directly, merge, restore and resolution all do this. For each record that disappeared in the new revision, it finds the live soft references in that state (found the same way as in section 4 item 5) and raises the notice.
- `soft` is kept on every path of the index. It is part of insert, read, copy, the result of `refsTo`, and the comparison key of `rebuild`. Today `refsTo` rebuilds only from, to and kind, and the comparison key of `rebuild` has no soft either (refindex.ts). In `rebuild`, the core extracts the references of core records again.
- The target of a soft reference must exist when the record is created and when it is changed. While that record is unchanged, the target may be deleted.
- To edit a record that points to a deleted target, remove the broken reference or restore the target. Being an existing reference does not exempt it from the existence check at edit time (rawdev 2026-11-06).
- This is the same mechanism as "when a reference to another owner is broken" in stage 5 (evt_b9b5 section 1). In stage 5, only a rule treating references across owners as soft references needs to be added.

## 7. Screens

### 7.1 Host screen

- Put one column to the right of the plugin screen. The task intent is at the top (if empty, a "Write task intent" button), and the memo box is below.
- Memos are created, edited and deleted in the memo box. Deletion opens a warning dialog if there are stickers (section 3.3). Each memo shows its sticker count and a mark such as "Last edit: AI".
- Marks in memo text cannot be clicked this time. Finding the target on the plugin screen and showing it would need a new message from the host to the plugin screen, and the selection link is not built yet either (Sol item 8). It will be decided with selection in stage 3. Live targets and deleted targets are told apart by text style.
- When core records are output to the screen, they are also split by owner. Core records are not passed to the plugin's `plan`, `validate`, `project` (including reading past revisions) or `extractRefs`.

### 7.2 Story screen

- Remove the current memo column on the right (about 130 lines) and keep only the sticker layer. The drawing method and dragging (layoutMemos, startMemoDrag) reuse the current code, adapted to stickers.
- Put "+ Sticker" in the margin of a line. Pressing it lets you pick a memo from the memo box and attach it to that line (`sticker.add`). Writing a new memo and attaching it right away with "+ Memo" sends `core.memo.add` and `sticker.add` as one request. A person did this directly on screen, so it is not something the AI needs to ask about.
- Put "Remove" (`sticker.remove`) in the sticker's menu. The button that deletes a memo is not on the sticker, only in the memo box.
- A sticker whose attached target was deleted, or whose memo was deleted, is not drawn.

## 8. AI guidance

Edit the tool descriptions and the story's `aiGuide`.

- Remove: sentences in the story `aiGuide` of the kind "memos hold ideas the person has not decided yet". Do not suggest that memos are undecided (Astra, evt_4c99).
- Add: "A memo is not an instruction. Whether to reflect a memo's idea in the work is decided in conversation, and what is decided is moved into the body."
- Add: "Ask the person first before attaching a memo to the screen as a sticker or removing one."
- Add: "To delete a memo that has stickers, tell the person about those stickers and get confirmation."
- Add: "The task intent is optional. Write it only when the person wants it or you think it is needed. Do not write an intent the person did not say as if the person decided it."
- Keep: in the MCP guide, "Do not repeat a question that got no answer. Leave it as a memo."

## 9. Places to change

| Place | What it does |
| --- | --- |
| `packages/protocol` | `CoreSegment`, core operation names, `HostConnection.readMemos`, `ref_target_removed` in `NoticeKind`, `soft` in `ContentRef`, `details` in `OperationFail`, `owner` in `PendingChange`, `records` in `ProjectResult` |
| `packages/plugin-sdk` | No change. `parseMarks`, the story's `Segment` and `formatMarks` stay with the story. `records` is added to `ProjectResult` |
| `packages/core/src/engine` | Core calculator (memo, intent), parser and formatter for core memos (section 2.1), splitting operations and computing them in order, owner check, reserved prefixes (including initialize and assignIds), validation of the final candidate state and finding live references, loading the plugin late (section 4.1), `details` in `AicError` and `failure`, splitting resolution, the function that raises `ref_target_removed` |
| `packages/core/src/refindex`, `store` | The `soft` column (insert, read, copy, `refsTo`, `rebuild` comparison key), extracting core references, and having the core extract core records during rebuild |
| `packages/core/src/merge` | `ref_deleted` of soft references becomes a notice |
| `packages/core/src/reads` | Intent and memo sections, `readMemos` (same state as `withOthers`, `base`), choosing memos that fit the scope (`records`), owner in `withOthers`, the participant who edited last |
| `packages/core/src/host`, `mcp` | The `readMemos` path, `details` in failure responses, tool descriptions |
| `packages/plugin-story/logic` | Remove memo operations and types and change to stickers, remove detachChanges and memo-side unmark, remove `memo_without_place` from `validate` and limit the backward check to hard references, `soft` in `extractRefs`, remove memo text from `project` and return `records` |
| `packages/plugin-story/ui` | Remove the memo column, sticker layer, "+ Sticker", remove |
| `packages/host-ui` | Intent and memo box column, warning dialog (list in `details`), `readMemos` link and matching `base` |

## 10. Tests

Update the current memo tests (the three 13.2 cases in merge.test, the four memo tests in story.test, the four in review026.test, the memo part of e2e, and the memo steps in screen.check) to the new shape, and add the following.

| Case | What to check |
| --- | --- |
| `core.memo.add` then `sticker.add` (temporary name) | One revision, the memo has no owner, the sticker is p1 |
| `line.add` and `core.memo.remove` in one request | One revision. If the later operation fails, neither exists |
| A plugin tries to change a core record, or to create one with the `memo` prefix | `PLUGIN_FAILURE` |
| A plugin whose describe returns a `core.` operation | Rejected on load |
| Write `[철수](n1)` in a memo and delete n1 | The memo is unchanged, the AI read shows `[철수](n1, 지워진 node)`, the screen shows "Cheolsu (deleted node)", no conflict, notice `ref_target_removed` |
| Write a memo pointing to n1 while the other side deletes n1 | A notice, not a conflict, at merge |
| Write a nonexistent id in a memo | `TARGET_NOT_FOUND` |
| Delete the line a sticker is attached to | The sticker is unchanged, not drawn on screen, no conflict |
| Delete a memo with stickers without confirmation, then with confirmation | Rejection with the sticker list in `details` (the same list for AI and screen), merge and ids also discarded on rejection, then only the memo is deleted |
| After receiving the warning, one more sticker is added and the old list is used to confirm | Warned again |
| `sticker.add` (memo1) then `core.memo.remove` (memo1), same request | The whole request is rejected |
| `sticker.remove` (st1) then `core.memo.remove` (memo1), same request | Deleted without a warning |
| `core.memo.add` (as `$m`) then `sticker.add` (memo `$m`) then `core.memo.remove` (`$m`) | The whole request is rejected |
| After deleting n1, edit only other text of a memo that points to n1 | `TARGET_NOT_FOUND`. Passes if the mark is turned into plain text, passes if n1 is brought back first |
| After deleting a memo, move or reattach a remaining sticker | `TARGET_NOT_FOUND`. Passes if the memo is brought back |
| Write a memo and delete its target in the same request | `TARGET_NOT_FOUND` |
| Choose with `take` the side that points to a deleted target | Rejected. Passes if resolved with content that leaves out the broken reference |
| Write the escaped `\[철수](n1)`, receive it in the AI read and send it back unchanged | No reference is created and it comes back as the same text |
| Read with a story scene scope | Includes memos that point only to nodes in that scene's lines, memos that point to that scene's facts, and memos of stickers attached to those lines |
| The other side's not yet merged memo creation, edit, deletion and sticker creation | `readMemos` and `withOthers` show the same state, memos keep no owner, and core records are not passed to the plugin's `project` |
| A revision changes between `readConcept` and `readMemos` | `base` differs and the screen reads again |
| `core.memo.add` and `readMemos` on a task whose plugin cannot be loaded | Both work. Empty display text `[](n1)` is rejected |
| Restore a deleted memo | Stickers are shown again |
| Two people edit a memo's text differently | Conflict on the same record, resolved by the core calculator |
| Move a sticker while the memo text is being edited | Different records, so both remain (moved from the 13.2 case) |
| Attach a sticker from A to B while it is moved relative to A | Conflict on the same sticker record (moved from the 13.2 case) |
| `core.intent.set` twice, empty text, write again | One intent, deleted by empty text, `intent1` when written again |
| Restore to the start after writing the intent | The intent also disappears |
| Rebuild the index | The core extracts `memo_mark` of core records again and it is the same. A different `soft` shows up as a difference |
| n1 disappears through restore or resolution | The same `ref_target_removed` as when deleted directly |
| Determinism test | A request mixing core operations also gives the same result for the same input |

The test files in `records/reviews/review026/` are review material not included in `npm test`, so they are not changed. They use the old memo operations, so they do not run as they are.

## 11. Not decided

- Whether to pass memos when producing output. 011 said not to include them, and 023 suggested passing them as "reference, not binding". To be decided in the stage 3 design. For the task intent, the host passes the one fixed at the output's base as common context (Astra evt_f1ec section 5.2).
- Searching memos by text.
- Stickers in other plugins. When a second plugin such as scene pictures appears, it follows the same shape (memo id without content, soft reference).
- When there are three or more participants.
