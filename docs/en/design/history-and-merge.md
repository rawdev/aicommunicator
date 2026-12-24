# History and merging

> English translation of [the Korean original](../../ko/design/history-and-merge.md). The Korean file is the source.

In AIC, the content of a work is its history. The current content is the result of following the history from the start, and history is never deleted or overwritten, only added to. The person and the AI each edit in their own history, and the core merges the differences at the next request. This document covers records and revisions, the shared history and each participant's overlay, merging, conflicts and resolving them, the AI's undo (`restore`), the person's undo and redo, and reading the work's history. The person edits and undoes on the screen, and the AI does the same through MCP tools (`apply_operation`, `read_changes`, `read_history`, `restore`). A plugin only computes and checks operations. It does not handle history directly.

## 1. record

1. Each single thing drawn on a concept screen is a record. A record has an id, a kind (`type`), an owner (`owner`) and content (`content`). The person and the AI point at the same thing with this id.
2. The owner is the id of the plugin instance that has the record (such as `p1`). A record that the core has (a core record) has an empty owner. Core records are instance records (`p1`), screen groups, memos (`memo1`), the work intent (`intent1`), the work brief (`brief1`), links (`lnk1`), questions (`ask1`) and answers (`ans1`).
3. Core records are not passed to a plugin's `plan`, `validate`, `project` or `extractRefs`. If a plugin tries to change a record with a different owner, it is `PLUGIN_FAILURE`.
4. The id prefixes `memo`, `intent`, `brief`, `lnk`, `ask` and `ans`, and the operation name prefix `core.`, are reserved by the core (`CORE_ID_PREFIXES`). The prefix of links is `lnk`, not `link`, because the public example plugin (`examples/outside-tool`) already uses the prefix `link` for its own records. If `link` were reserved, the core would refuse that example's new records such as `link1` as overlapping an id reserved by the core (`PLUGIN_FAILURE`). The kind (`type`) of a link record is `link`, the same as that example's record kind, but core records have an empty owner, so they are told apart.
5. **References.** When a record points at another record, it is kept in the reference index (`ref_index`). The core extracts references of core records, and the plugin's `extractRefs` extracts references of plugin records. There are hard references and soft references (`soft`). The target of a hard reference must always exist. A soft reference (a mark inside memo text, a sticker's memo and target, a link's start and targets) remains even if its target is deleted. When the target of a soft reference disappears, it is not a conflict or a refusal. A notice `ref_target_removed` is attached instead.
6. Whether content is the same is compared as JSON written in a fixed order. Content that means the same but is written differently is not treated as the same. The AI reads and explains such cases.

## 2. revision

1. Changes are stacked in units of revisions. One revision is one request, and inside it each changed record has a change row (`changes`). A change row has the record id, kind, owner, the content before the change (`before`) and the content after it (`after`). When a record is created there is no `before`, and when it is deleted there is no `after`.
2. Revision ids are order numbers within the work, `h1`, `h2`, ..., and all branches share one sequence.
3. A revision has the participant, the name of the connected tool and model (`tool`), the request id, the cause (`cause`), a summary (`summary`) and the creation time. The cause holds things such as the operation input, the person's words that led to the change (`human_words`), the person's selection id, the results handed over, report ids, and the answer the person chose (`chosen_by_human`). Who changed what is kept for every change.
4. **Kinds (`kind`).**

    | Kind | Meaning | Where it goes |
    | --- | --- | --- |
    | `init` | The first records when the work is created | Shared |
    | `op` | One operation request (`apply_operation`, an operation on the screen) | Participant |
    | `merge` | A merge that put another participant's revisions into the shared history | Shared |
    | `correction` | A correction that resolved a conflict | Shared |
    | `restore` | An undo by the AI or the person (`restore`) | Participant |
    | `instance` | A change to an instance record, such as adding an instance or raising a plugin version | Shared |
    | `switch` | Moving the editing instance. A control record with no changed records | Shared |
    | `undo`, `redo` | The person undoing and redoing their own change that is already in the shared history | Participant |
    | `withdraw`, `reinstate` | A marker of the person withdrawing, or putting back, their own change that is not yet in the shared history. No records change | Participant |
    | `question` | Adding or deleting a question or an answer in the question box ([question box](questions.md)) | Shared |
    | `talk` | The record of an ended discussion ([what a discussion is told](discussion-context.md)) | Shared |

5. If a request is sent again with the same request id, the saved response is returned. If different content arrives with the same request id, it is `REQUEST_ID_REUSED`. This check runs before every other check. This is so a retry after the save succeeded but the response was lost does not look like a refusal.
6. A request is either saved whole or refused whole. Wherever it is refused, the merge, new ids and content are all thrown away, so a refused request never moves the shared state forward.

## 3. Shared history and each participant's overlay

1. Each work has one shared history and one history per participant (branches, `branches`). The person's changes are stacked in the person's history, and the AI's changes in the AI's history. A participant never puts their own changes into the shared history through their own request.
2. A branch has the point where it split off, its end, and the last revision reflected in the shared history (`lastApplied`). A participant's revisions not yet in the shared history are the revisions after `lastApplied`.
3. The end state of the shared history is kept in the `records` table. Records whose state, as a participant sees it, differs from the shared state are kept in the `overlays` table. An overlay is built by placing that participant's remaining revisions, in order, on top of the shared end state. The two tables exist so the history does not have to be followed from the start, and they can be rebuilt at any time from `changes` and `merges`.
4. **What each side sees.** The state the AI reads is the shared end state plus the AI's overlay, and the person's changes not yet in the shared history come along, written separately. The person's screen draws the shared end state, the person's overlay, and the other participants' non-conflicting changes placed on top (`withOthers`). What the AI changed stays on the screen with a mark, so the person can see what the AI changed in the meantime.
5. **Same and different.** A participant's history being the same as the shared history means every record that participant sees has the same content as the shared end state. Even if the revisions along the way differ, it is the same if the end state is the same. The core makes this comparison and finds conflicts using only stored record content and the reference index. It does not run plugin code again.
6. **Participants.** One participant is one AI seat. Even if a different AI tool connects as the same participant, it is the same participant and inherits the remaining overlay. To have one more AI, create one more participant. Several AI conversations of the same participant writing at the same time is prevented by the cursor (covered in the cursor document).
7. **"Confirmed if nothing is said".** A difference that does not conflict is confirmed if the person says nothing. There are no states such as proposed or fixed. While the person does not step in, the AI keeps working in its own history, and the merge happens all at once, up to that base, when the person steps in.

## 4. Base revision and the next event

1. A write request carries a base revision (`base`). The AI uses the revision given by the previous response or by `read_concept` as the next base.
2. The requests in which a merge happens (events) are requests that change the concept (`apply_operation`, operations on the screen), starting a result generation (`begin_generation`), undo (`restore`), adding and switching instances, and the person's undo and redo. Reads and selections are not events. Questions and answers in the question box are saved without a merge and do not change the AI's next base ([question box](questions.md) section 3).
3. **Processing order.** One event is one storage transaction.
   1. Retransmission check (item 5 of section 2).
   2. Base check. If the revision is not in that work, it is `INVALID_INPUT` (`base_unknown`). If the base is before the last `switch`, it is `INVALID_STATE` (`switched_since_base`), and the response carries that switch and the current editing instance. If it is before the end of the requester's own history, it is `base_behind_own_end`, and if it is before the base used for merging by an earlier successful request, it is `base_regressed`, both `STALE_BASE`. Even if two tools send from the same base as the same AI seat, the one saved first moves the end forward, so the later one is refused here and must read again. A discussion between AIs differs in two ways. An answer in a turn is accepted if its base is not earlier than the moment the turn was received, and the records it writes are then compared with the AI's own changes too. A request that gives turns or ends the discussion is refused with `INVALID_STATE` (`person_wrote_after_base`) if a person wrote on that screen after the base ([taking turns](turn-taking.md) section 3).
   3. Merge (section 5). For each participant other than the requester, that participant's revisions up to the base are put into the shared history.
   4. Operation computation. On the state after the merge, the plugin's `plan` and the computation of core operations run. If a record this request actually uses was changed after the base, it is `record_changed_after_base`, `STALE_BASE`. If the target of a content reference was deleted, it is refused. If only its content changed, it passes and a notice is attached.
   5. Save. The candidate state is checked (`validate`), and the requester's revision is saved in the requester's history. The request record (`requests`) keeps the response and the base used for the merge.
   6. Response. It returns the saved revision, what was merged, notices, conflicts and the editing instance (`editing`).
4. An `apply_operation` with no operation (neither steps nor resolves) changes nothing and only merges the other participants' changes up to the base. It is used when the AI needs the id of something the person made on the screen. The point is to keep the AI from guessing ids.
5. If there is nothing to merge (most requests), the merge ends without reading all records and the requester's state.

## 5. Merging

1. **The unit is a revision.** Participant Y's revisions up to the base are tried, in order, against the shared history. Revisions after the base have not yet been seen by the requester, so they stay in Y's overlay. A revision goes in whole or stays whole. This is so that things the plugin edited together also move together.
2. **Conflicts.** When one revision is put in, it is a conflict if:
   - The same record was changed to different content by that revision and by a change that entered the shared history after it, or by the requester's overlay (`same_record`). If it was changed to the same content, there is no conflict. If a participant changed a record and then changed it back, it counts as no change. If the end state is the same even though the steps differ, it is not a conflict.
   - The other side deleted a record that the revision points at with a hard reference, or the reverse (`ref_deleted`). For example, the person deleted a character, and the AI added a line in which that character appears.
3. **What is not a conflict.** If a record used as a position was deleted or moved, it is a notice (`position_removed`, `position_moved`). Thanks to order values, a new line stays between its neighbors, and the AI judges whether it no longer makes sense. If a reference target was not deleted and only its content changed, that is not a conflict either.
4. **It stops at the first conflict.** That revision and everything after it stay in Y's overlay, and the conflict is written in the `conflicts` table. We accept that one conflict also holds back later independent changes. Picking out only the independent later revisions would silently merge things wrongly whenever that judgment is wrong.
5. **The merge revision.** The revisions put in enter the shared history as one `merge` revision. Its parents are the shared end and Y's last revision that was put in, and the `merges` table records the revisions put in as "put in with the original content". The parents of a stored participant revision stay as they were when it split off. This is so the history is never overwritten.
6. **There is no separate merge command.** Correcting a difference that appears on the screen is itself the merging process. The person does not command a merge. When the person says "change it like this", the AI edits. The exception is when the editing instance is switched. Unresolved conflicts are resolved before a switch (switching is covered in the editing instance document).

## 6. Conflicts and resolving them

1. **Who points it out.** The AI receives the conflict at its next read and must point it out to the person. The conflict is also shown on the person's screen.
2. **Two ways to resolve.** Write `resolves` (the list of conflict ids to resolve) in `apply_operation`, and
   - resolve by writing the content with operations. With no operations, what the requester sees is used as is.
   - pick one side whole with `take: "mine" | "theirs"`. Revisions on the side not chosen that touched the conflicting record are withdrawn whole, and the withdrawn revisions are listed in `withdrawn` in the response. In this case steps are left empty.
   When the person clicks one of the two contents on the screen to choose, it becomes the same request.
3. **Only as reviewed.** If the base does not contain the revisions of both sides of the conflict, it is `conflict_not_seen` (`STALE_BASE`). If the record changed again after the conflict, it is `changed_since_conflict` (`CONFLICT`). If the conflict was already resolved, it is `already_resolved` (`INVALID_STATE`). This is so that if a new change happened while the person was choosing, they look again. If the correcting operation would edit a record not in that conflict together with the other side's remaining changes, it is `touches_unresolved` (`CONFLICT`, "read again first").
4. **Protecting the person's changes.** There are two things the AI may resolve without asking the person: withdrawing its own change to match the person's side, and keeping the person's change as is while also keeping its own change. In that case it says what it did in its answer, and a mark stays on the screen. A correction that would throw away even part of the person's changes is not confirmed until the person chooses. The core checks, field by field, whether the values of the fields the person's revision changed are still there in the correction result. If they are not, and the cause contains no choice by the person (the person's own request, or `chosen_by_human` written down by the AI), it is refused with `human_change_discarded` (`CONFLICT`). `human_words`, which records the words that led to a change, does not count as a choice.
5. `chosen_by_human` is written only when the person answered about that conflict or undo. The core cannot check that the words really came from the person, so this is a device against mistakes. It cannot stop an AI from writing it falsely.
6. **The correction revision.** A correction enters the shared history as a `correction` revision. All original revisions handled by the correction are recorded in `merges` as "handled by correction". The original history is not edited. Other changes in the same revision are not left out of the correction result either.
7. **After that.** After the correction, the remaining revisions are compared right away with the new shared state, and anything that does not fit is written as a conflict in that response. The next merge looks again starting after the handled revisions. If the correction were only added at the end, the next merge would stop again at the first conflict.
8. For conflicts in core records (memos, the work intent), the core computes the correction. For conflicts in plugin records, the plugin computes it. The rule protecting the person's changes is the same.

## 7. Undo (restore)

1. "Put it back the way it was" is a new revision that writes the content of an earlier revision again. It does not delete history. The whole work can be put back even after a commit or after the editing instance has been switched.
2. The MCP tool `restore { document, request_id, base_revision, to_revision, records?, chosen_by_human? }` and the screen API `POST /api/documents/:id/restore` are the same. The revision to go back to (`to_revision`) and the base revision are separate, and the base goes through the same base check as other events. If `records` is given, only those records are put back. Without it, the whole work is. Giving a record that exists neither in the target revision nor now is `TARGET_NOT_FOUND`.
3. The result is stacked in the requester's history as a `restore` revision. The cause records the revision gone back to and the chosen records.
    - **The content gone back to.** It is the state the requester saw at that revision. For a shared revision, it is the shared state at that time with the requester's revisions not yet in the shared history by then on top. For a participant revision, it is the state that participant saw then. While no person's screen is open, the AI's changes do not enter the shared history, so using only the shared state would erase what the AI wrote before a shared revision such as a switch, even on other screens (2026-12-06).
4. **What is not put back.** Instance records, screen group records, and the questions and answers of the question box exist only in the shared history, so they are not put back. So `restore` does not switch the editing instance and does not lower a plugin version. To go to an earlier screen, switch again. The records of deleted screens and of screens moved to archived work are also left as they are now and noted in the summary. This is because deleted screens refuse writes.
5. **Protecting the person's changes.** If the AI's undo would change the value of a field that the person last changed in the shared history, `chosen_by_human` is required. Without it, it is `human_change_discarded`. Undoing the AI's own changes goes through as is. An undo called by the person has no such check.
6. This edits the concept, so it needs the cursor. If the cursor is on the other side, it is refused.
7. There is no feature to take out just one particular revision. On the person's screen, the undo in section 8 does that job.

## 8. The person's undo and redo

On the screen, the person undoes and redoes the change they just made, one step at a time, with Ctrl+Z. The AI does not use this feature. It uses `restore`.

1. **One step.** One operation request that the person sent from one screen, that is, one `op` revision of that person, is one step. Several operations in a request are undone together. Only that person's `op` on that screen is affected. Switching, renaming, deleting a screen, memos, answers in the question box and the AI's changes are not. No separate list is stored. Steps are found from history, so they carry on after a refresh or a core restart.
2. **A change not yet in the shared history is taken out of history.** That revision R is withdrawn from the person's history, and the fact is recorded as a marker revision with no changed records (`withdraw`, cause `{ withdraw: R }`). A withdrawn revision is left out of what that person sees, of merging, of the `read_changes` the AI receives, and of the waiting list of `aic watch`. The AI sees only that the last revision number went up by one, and no content is sent. The marker is kept as a revision because caches in other cores using the same database notice changes through the last revision. Even if the AI edited the same record on the shared side after R, it is not refused. Without R, that record shows the value the AI set. If R is caught in an unresolved conflict, it is `open_conflicts`.
3. **A change already in the shared history is undone with a new change.** This is so a change the AI has already read is not erased. For each change row of R, a new revision (`undo`, cause `{ undo: R }`) puts the record back to `before`. Records R created are deleted, and records R deleted are created again. If even one of R's records now has a value different from R's `after`, the whole undo is refused with `changed_after` ("The AI or someone else edited this part after that, so it was not undone"). Undoing only part could leave the screen inconsistent. Even when refused, the step stays in the list, and the undo does not skip that step to undo something earlier.
4. **Redo.** A withdrawn R is put back with a `reinstate` marker. If, in the meantime, other changes by the same person entered the shared history and pushed R out of the remaining range, a new change (`redo`) that writes R's after values is used. Redoing a step that undid an R already in the shared history is a `redo` (cause `{ redo: R }`) that writes R's `after` again, and if the current value differs from R's `before`, it is `changed_after`. Making a new change after an undo empties the redo list. A withdrawn R is not deleted. It stays and is visible in `read_history`.
5. **Checks.** The content after an undo and after a redo goes through the plugin's checks. If they fail, it is `invalid_after_undo` or `invalid_after_redo`. Even if it is not the screen being edited now, the person's changes on that screen are undone, because a screen's concept can now be edited when it is not the editing instance (rawdev 2026-12-11; before that it was refused with `not_editing_instance`). A screen moved to archived work is `moved`. If there is nothing to do, it is `nothing_to_undo` or `nothing_to_redo`. If the AI has the cursor, it is refused. If the screen was deleted, it is `instance_inactive`. The AI's changes that are not yet in the person's view are not visible to the check, so in that case the undo goes through, and at the AI's next request the merge reports a `same_record` conflict.
6. **API.** `POST /api/documents/:d/undo` and `/redo`, body `{ requestId, base, instance }`. `GET /api/documents/:d/undo-state?instance=` gives `{ canUndo, canRedo }` and a summary of the next step. All of these accept only the person's connection ID, and the AI's connection ID gets 403. There is no MCP tool.
7. **Screen.** The top bar has [Undo] and [Redo] icon buttons. They are dimmed when there is nothing to do, and hovering shows a summary of the next step. When focus is on the host and not in a text field, Ctrl+Z (Cmd+Z on macOS) is undo, and Ctrl+Shift+Z and Ctrl+Y are redo. The host cannot receive keys pressed inside a plugin screen (iframe), so when focus is not in a text field, the plugin sends those keys with `call('undo')` and `call('redo')`.
8. **How the AI learns about it.** Undo and redo reach the AI through `read_changes` and notices like other changes. The summaries are "Undone by the person: (summary of R)" and "Redone by the person: (summary of R)".
9. **What does not exist.** Undoing someone else's change when several people edit together, undoing switches, screen deletions and memos, and grouping an action split over several requests into one step.

## 9. Reading the work's history

1. **`read_changes { document, since? }`.** It returns, separately, the new changes since the last read and the requester's own changes that remain from before. The AI calls this first when it starts working, and does not repeat changes left by an earlier session as new requests. Along with participant revisions, it also says who made the corrections, switches, instance additions, version raises, and questions and answers of the question box that went straight into the shared history. A switch is written like "Switched: from p1 to p2 (switched by the person, h40)", and an operation that handed over results like "Operated by handing over s2, s3 of result a3". Changes the person withdrew before they entered the shared history, and their markers, are not included. The screen uses the same read (`GET /api/documents/:id/changes?since=`, host call `readChanges`), and builds sentences in the screen's language from the kinds and values the core gives along with them.
2. **`read_history { document, at }`.** If `at` is a revision, it returns the state at that time (text drawn by the screen of the instance being edited then), what changed, the cause, the participant, the tool, whether it is in the shared history, and its parents. A selection in the cause is expanded to show the chosen text, the person's words and result ids. A revision the person withdrew carries `withdrawn`. It reads even if the screen being edited then is now a deleted screen or a screen moved to archived work. If `at` is a record, it returns the revisions that changed that record (who, summary, content before and after), and also scans corrections, the initial revision and instance revisions that went straight into the shared history. The screen API is `GET /api/documents/:id/history?at=`.
3. **The base for a past state.** Viewing the past and the base of a result are rebuilt fixed to two revisions: the shared end at that time and the participant's end at that time. It is read with the plugin version written in the instance record at that time, and if the current core's plugin is lower, `incomplete: "older_plugin"` is attached.
4. `read_image` and `read_content` also draw the state at that time when given `revision`.
5. Reading memos, results and history works even if the plugin cannot be loaded.

## 10. Where the code is

- `packages/core/src/history/history.ts`: revisions and branches, end state computation, overlays, withdrawn markers (`liveRevisions`, `withdrawnIn`).
- `packages/core/src/merge/merge.ts`: merging by revision (`mergeUpTo`), finding conflicts, continuing after a correction. Decisions use only stored data and do not call plugins.
- `packages/core/src/refindex/refindex.ts`: the reference index and soft references.
- `packages/core/src/engine/engine.ts`: the processing order of events, the base check, corrections (`applyCorrection`), `restore` and protection of the person's changes (`checkRestore`).
- `packages/core/src/undo/undo.ts`: the person's undo and redo.
- `packages/core/src/questions/questions.ts`: putting questions and answers straight into the shared history (`applyQuestions`).
- `packages/core/src/reads/reads.ts`: `readChanges`, `readHistory`.
- `packages/core/src/mcp/mcp.ts`: input and descriptions of the MCP tools.
- Tests: `packages/core/src/history/history.test.ts`, `tests/e2e/undo.test.ts`, `tests/conformance/restore.test.ts`, `tests/conformance/questions.test.ts`, `tests/conformance/turn-context.test.ts`.

## 11. Decision records

- [999 section 3, history](../history/999_decisions.md) (stacking, each side's history, confirmed if nothing is said, conflicts, the person's choice, participants)
- [999 section 3.1, multiple plugins and history transactions](../history/999_decisions.md) (undo after commit, the person's Ctrl+Z)
- [006 history and shared changes](../history/006_history_and_shared_changes.md) (pointing at the same history point and recovering)
- [011 section 8, the core's storage structure, section 9, each side's history and merging](../history/011_first_loop_detail_design.md)
- [017 section 4.2 history, section 4.4 merge](../history/017_first_loop_module_design.md)
- [029 section 4, handling one request, section 6, soft references](../history/029_core_memo_detail_design.md)
- [032 section 3.3, the editing instance, section 3.6, stage B](../history/032_common_protocol_detail_design.md) (`switched_since_base`, `restore` does not switch the editing instance)
- [032 section 22 item 8](../history/032_common_protocol_detail_design.md) (requests with nothing to merge)
- [032 section 42, the person's undo and redo](../history/032_common_protocol_detail_design.md)
- [033 section 4.3](../history/033_shared_artifacts_detail_design.md) (raising a plugin version is a revision put straight into the shared history)
- AiAkiv evt_41ce12d5e53246579494b35b34df64c0 (2026-11-30, the method for the person's undo)
- [question box](questions.md) sections 2 and 3 (2026-12-23, questions and answers go only into the shared history and do not change the base)
