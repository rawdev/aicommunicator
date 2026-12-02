# aicommunicator review: a design that links the overall goal to the roles of several plugins

> English translation of [the Korean original](../../ko/history/028_fable_review_multi_plugin_goal.md). The Korean file is the source.

- Written: 2026-11-04
- Author: Claude (Fable 5.1)
- Reviewed: Astra's design (AiAkiv event `evt_4ff1b51bab1344809dbfeeb6bf6194dd`, the 2026-11-04 conversation between rawdev and Astra). The background document is [task tree](../plugins/task-tree.md). The task tree screen itself is outside the scope of this review.
- Documents compared: [999 decisions](999_decisions.md) sections 1, 2, 3 and 4.2, [010 draft design](010_plugin_architecture_draft.md) sections 5, 5.1, 5.2, 7, 8.1 and 13.3, [011 detail design](011_first_loop_detail_design.md) sections 5, 9.2 and 13.
- Code compared: on the stage2 branch at `2ca3137`, `packages/protocol/src/index.ts`, `packages/core/src/engine/engine.ts`, `packages/core/src/refindex/refindex.ts`, `packages/core/src/store/store.ts`, `packages/core/src/reads/reads.ts`, and, to see reference extraction and checks, the relevant parts of `packages/core/src/merge/merge.ts` and `packages/plugin-story/logic/index.ts`. I read the code only as evidence for "does it fit the current structure". This is not a stage 2 code review.
- This document records whether the design fits the purpose of AIC and 999, and whether it fits the current structure. It does not change decisions and is not written into 999. Where I write "confirmed in code", I read the code to confirm it. The other judgments are my guesses.

## 1. Overall judgment

The skeleton of the design fits the purpose of AIC. "Why is this screen used in this task" and "which plan was being carried out when this change was made" fill the gap that 999 section 3 describes: "intent that is not in the records cannot be known from history alone". Having two screens point to the same target by id without copying content is exactly 010 section 5.1. Section 7 of the task tree document states the same principle.

Half of it fits the current structure. The id scheme and the reference index are per task, so references between plugins are also found and merged as they are (confirmed in code). The reason for a change fits without changing the storage structure if a field is added to the revision's cause (`cause`). Three things do not fit. The core runs only one plugin. When the same participant deletes something another screen points to, nothing stops it. There is no place to keep the goal and the roles, and there is no path to edit an instance record.

rawdev has four things to decide: where the goal lives (the task's own record, or the root of the task tree), whether the core holds the role text, whether it is required or optional for the AI to write the reason for a change, and whether to accept the asymmetry that a person's screen changes have no reason (section 5). The rest are details for the three AIs to decide.

## 2. Comparing the design with 999 and the documents

### 2.1 What fits

- **The goal on the task, the role on this task's instance.** 010 section 5.1 split the package id from the instance id because the same package can be used several times with different settings. Putting the role on the instance rather than the package follows that split. The instance record `p1` in 011 section 5.1 is that place.
- **Point to the same target by id and do not copy it.** Same as "point to the same thing by id" in 999 section 3, TargetRef in 010 section 5.1, and "do not copy another screen's content, refer to the existing target" in task tree section 7.
- **Leave a reason on a change.** The Revision in 010 section 5 holds "the request that caused it", and section 8.1 said the revision keeps "the basis of the request, selection and utterance". "Which plan was being carried out when this was changed" is one kind of that basis.
- **Separate done from achieved.** To keep "do not have judgment states such as proposed or fixed" in 999 section 3 and "progress information is not a new approval state common to AIC" in task tree section 5, done must be content of the tree record, and achieved must be words that someone judges and writes. The design separates them that way.
- **The core finds linked material, and the plugin and the AI interpret its meaning.** This is exactly the boundary in 017 section 1 and 010 section 5.

### 2.2 What may go wrong

- **Risk that the goal ends up outside history.** The design only says the goal goes on "the whole task". A task (the `documents` table) currently holds only a title and a creation date, and it is not part of history (confirmed in code, store.ts line 6). If the goal is put in such a field, two people editing it differently cause no conflict, and the change is not kept in history. 999 section 3 said "who changed what is kept for every change", and task tree section 6 said that when a higher goal changes, the lower plans are checked again. The goal must be a record. Which record is the decision in section 5.1.
- **Risk that the role text stays only as a record.** "Why is this screen used" tends to be written once at the start and never read again. As the task goes on, the role changes but the text stays. To match "what is decided in conversation is moved to the concept screen" in 999 section 2, that text must always be visible on screen. See section 4.
- **If a reason is always required, the check turns off.** This is the same as what we saw in 026 section 4. If the tool description says to write a reason for every change, the AI writes something plausible. The reason must be optional, and the reasons written must be visible on the tree side so that a person can notice a wrong reason.

## 3. Following the two-plugin example through the current structure

The example is from the design. One task has plot (here the story plugin `p1`) and a task tree (`p2`). Tree task `t2` "strengthen the foreshadowing" points to scenes `s3` and `s5`. While doing `t2`, the AI edits text line `l7` of `s3`.

| Step | In the current structure | Where confirmed |
| --- | --- | --- |
| Add `p2` to the task | Not possible. `createDocument` makes one instance, and a request to add or change an instance is `UNSUPPORTED_CAPABILITY`. 011 section 9.2 wrote that request as an event, and section 13 put it off to stage 5 | engine.ts from line 97, line 195 |
| Send a tree operation | Does not run. The request's `instance` is used only for the change's owner field, and plan, validate, extractRefs and project always run with the plugin of `p1` | engine.ts lines 233, 306, 368, 433. reads.ts line 99 |
| Put the reference from `t2` to `s3` into the index | The extractor of `p1` receives `t2`, so no reference comes out. If an extractor is chosen per plugin, the index is per task and can be used as it is. `kind` is free text | engine.ts line 372, store.ts line 22 |
| A person deletes `s3` and the AI's `t2` points to `s3` (different participants) | Merge finds the records that point to `s3` in the index regardless of owner and writes a `ref_deleted` conflict. This also works between plugins. However, "the deleting side's co-deletion comes back only halfway" from 026 section 2.5 still applies | merge.ts lines 195 to 200 |
| The AI deletes `s3` while its own tree task `t2` points to `s3` (same participant) | Nothing stops it. The story `plan` does not know the tree and cannot edit `t2`, and the story `validate` looks only through its own extractor, so the references of the tree record are empty. The core has no check that a reference target exists. 010 section 5 said "the plugin checks consistency of the reference list, the core checks existence", but only the plugin side is implemented. So the tree keeps "strengthen the foreshadowing points to scene 3" while scene 3 is gone. This is the misunderstanding the design wants to prevent | engine.ts from line 353, plugin-story logic from line 491 (dangling_ref only looks at its own references) |
| The AI edits `l7` and leaves "changed while doing t2" | Add a field to `Cause`. `cause` is stored as JSON text in the revisions table, so the table does not change. Today `Cause` has four kinds: operation, person's words, selection, chosen words | protocol from line 80, store.ts line 15 |
| Read together "what changed because of t2" on the tree | Not possible. `read_history` returns the cause of one revision or the revisions that changed one record. There is no read or index that finds revisions by cause. While there are few revisions, scanning is fine | reads.ts from line 200 |
| The tree's `project` shows the current title of `s3` | Not possible. The tree plugin does not know the meaning of a story record, so the core must get the name from the owning plugin's `resolveTarget` and bundle it. The SDK has `resolveTarget`, and the core does not call it yet | plugin-sdk line 180 |
| Write the goal and role | No place for them. An instance record holds only package, version, digest, data version and active flag, and cannot be changed by a plugin operation. The core has no request to change an instance. Its precondition `checkInstanceChange` passes only when that instance has no remaining revisions and no open conflicts. If that condition applies to editing one line of role text, it can hardly be edited during work | engine.ts line 117, lines 195 to 210, line 323 |

Every blocked place is one that stage 5 of 011 section 13 ("a second plugin, `open_surface`, `readInterface`, a request that changes several instances") has to open anyway. The design adds only two new structural needs: a core check that reference targets exist (fifth row) and a read that finds revisions by cause (seventh row). Nothing requires changing the storage tables.

## 4. Can a mismatch be noticed

Looking in the design for ways that a person and an AI notice when the goal or role no longer matches reality, they split into those caught mechanically and those that need the judgment of a person or an AI.

These are caught mechanically.

- **The target being pointed to is deleted.** If another participant deletes it, it is a conflict (confirmed in code). If the same participant deletes it, it is caught only once the check in the fifth row of section 3 is added. When it is caught, follow 010 section 5.2: "do the deletion and the reference resolution as the same change, or mark it as an explicit broken link".
- **The target changes after the task is marked done.** If someone edits `s3` again after `t2` was recorded as done, the plan may be stale. The tree plugin's `validate` can raise the same kind of notice as "notify when only the content of a reference target changes" in 011 section 9.2. The core is not needed.
- **Marked done but no linked change.** If no revision carries `t2` as its reason and it is done, it means the task ended without doing anything, or the reason was not written. If the tree screen shows "0 changes from this task", a person will ask.

What needs judgment is "achieved". Whether editing `s3` makes the betrayal convincing is something only a person knows. The design is right to say it "must be checked separately". The structure's job ends at showing, in one place, what is needed for that judgment (the goal, the task, the current state of the targets being pointed to, and what changed because of that task). If that judgment were stored as a state, it would become a judgment state of 999 section 3, so it must stop at a person's words written into the tree record.

There are three places that may add records without reducing misunderstanding.

- **Role text.** Written once and not read. The role shows itself naturally through which screen's records the tree tasks point to. If the text is kept, it must always be visible at the top of the screen and must be an optional field.
- **A reason for every change.** If every change must say "while doing t2", the AI will look for something to write and write it. Keep the reason optional, and show the linked changes for each task on the tree side so that a wrong reason becomes visible. Check at write time whether the record named as the reason exists now (reject a task that does not exist as the reason), and leave ones deleted later as they are, since that is history.
- **A person's changes have no reason.** For a change made on screen, the host does not know which task it was made for. So "what changed because of this task" collects only the AI's changes. Whether to accept this, or to add a field on screen to choose "the task I am doing now", is the decision in section 5.4.

## 5. What to decide

### 5.1 The skeleton for rawdev to decide

1. **Where the goal lives.** (a) The task's own record. The core owns it as it owns `p1`, and the host screen shows it at the very top. A task without a task tree (today's story-only task) also has a goal. Any plugin can refer to it. (b) The root of the task tree. Only tasks with a tree have a goal, and the core does not know the goal. With (a), if there is a tree, the same content appears in two places, the top of the tree and the goal. With (b), a task without a tree has no goal. I think (b), plus "a task without a tree does not record a goal", is the approach in which the core knows the least. Either way, the goal is a record that is part of history (section 2.2).
2. **Whether the core holds the role text.** If it is a field of the instance record, the core owns it, so the core needs a request to edit it, and that request must have different preconditions from changing the version (last row of section 3). The host screen shows it at the top of each screen. If it is not kept, the role remains only as something seen through the tree's tasks.
3. **Whether it is required or optional for the AI to write the reason for a change.** If required, the check turns off (section 2.2). If optional, some reasons will be missing. I recommend optional.
4. **The asymmetry that a person's screen changes have no reason.** Either accept it, or add a field on screen to choose "the task I am doing now" so that screen changes after that carry a reason.

### 5.2 Details the three AIs may decide

- The shape of the reason field in `Cause` (the record id it points to and a short note), the existence check at write time, and how it is shown after deletion (whether to keep the name at the time of deletion with it).
- Where the core's reference existence check goes (after plan, before validate), and whether it rejects or marks a broken link.
- Naming rules for `kind` in the reference index and choosing an extractor per plugin.
- The shape of the read that finds revisions by cause, and whether to add an index or scan.
- The scope of the bundled read (one link step) and how the core calls `resolveTarget`.
- How the tree plugin's `validate` raises a notice when a target changes after done.
- Preconditions for the request that adds an instance and the request that edits an instance's description.

## 6. What to fix

These are fixes not to the design but to the structure that will receive it. All are in stage 5.

1. **A core reference existence check.** The check that 010 section 5 assigned to the core does not exist (confirmed in code). References between plugins cannot be caught by a plugin's `validate`, so the core must do it. In the candidate state after an operation, use the index to see whether the targets that changed records point to exist, and whether no other record points to a deleted record.
2. **Plugin selection.** Plan, validate, extractRefs, project and index rebuilding for an operation are fixed to `p1`. Choose the plugin by the change's owning instance, and run validate for each owning instance of the changed records.
3. **A request that edits an instance record.** Separate the preconditions for changing the version (no remaining revisions, no open conflicts) from editing description text.
4. **A reason field in `Cause`.** The storage tables stay the same. When the source is published, the protocol goes out as an experimental version (999 section 4.2), so adding the field now means the contract does not have to change later.
5. **A read that finds revisions by cause.** Add "revisions that carry this record as their reason" to `read_history`.

## 7. Judgment on Opus's opinions

I read these after settling the judgments above using only the design, the documents and the code.

| No. | Opus's opinion | Judgment | Basis |
| --- | --- | --- | --- |
| 1 | Linking targets already works with the same id scheme and reference index, and the role needs only one text field on the instance record | Only half right | It is right that ids and the index are per task, so finding and merging also works between plugins (merge.ts from line 195). But the extractor and checks are fixed to `p1`, and the core has no existence check, so nothing stops a deletion by the same participant (section 3). The text field on the instance record has no request to edit it, and the existing precondition blocks editing during work (engine.ts from line 200). It does not "already work" |
| 2 | The overall goal must not be a single one on the task. Keep only something like a task description in the core, and keep the changing goal as a plugin record | The conclusion is right, one reason is wrong | It is right that it overlaps with the top of the tree. But if "something like a task description in the core" is a field in the `documents` table, it is outside history and goes against 999 section 3 (section 2.2). Whether goal or description, text that changes must be a record. Which record is item 1 of section 5.1 |
| 3 | Put the reason for a change in `Cause`, not in a content reference | Right | A content reference belongs to a record, and a revision is not a record, so a content reference would need a separate link record, and that creates conflicts on deletion. `Cause` is exactly "the basis of the request" in 010 section 8.1, and it is JSON text so the table does not change (store.ts line 15). To add: check at write time that the reason target exists, and after it is deleted leave it as is but show the name it had when deleted |
| 4 | Separating done from achieved is the plugin's job. If the core takes it, it becomes a common approval state | Right | 999 section 3 "do not have judgment states" and task tree section 5. The core's job ends at showing in one place what is needed for the judgment (section 4) |
| 5 | The bundled read goes only one link step at first | Right. It is a detail | The cost in 023 was that screen text was 3.8 times the conversation, and bundled reads add on top of that. Starting with one step and writing in the response how to read more matches "targets not included and how to read more" in 010 section 7 |
| 6 | If the AI writes the goal and role it is a guess, so they must be visible on screen, and the reason field must be tested with a clean AI | Right | Sections 2.2 and 4. To add: the reason must be optional. If required, "always written, so the check turns off" from 026 section 4 happens as it is |
| 7 | It is built in stage 5, and nothing needs to be put into the storage structure in advance now | Right for tables, wrong for the contract | No table needs to change. `cause` and instance content are JSON, the index `kind` is free text, and changes already have an owner field (confirmed in code). But the principle in 011 section 1 is "storage structure and interface". The reason field of `Cause` is part of the protocol that will be published, so it must be added now (section 6 item 4). If the goal is decided as (a), that record must be created together when a task is created, or old tasks will have a gap. The preconditions of the request that edits an instance record must also be split now |

I checked items 3 to 6, which I agreed with, separately in code. Item 3 is from `Cause` and the `revisions` table, item 4 from the sentence in 999 section 3, item 5 from 010 section 7, and item 6 from the result in 026 section 4.

## 8. Limits

- The design is a conversation record, so its shape is not fixed. I read it as five parts: "goal, role, target reference, reason for change, bundled read". If Astra meant something else, that part needs another look.
- The task tree plugin has no record structure yet, so the example in section 3 follows only the text of the design. The shape of the extractor differs depending on whether a tree reference is a mark in text or a field.
- I only read the code and did not run it. "Confirmed in code" in section 3 means I read that line.
