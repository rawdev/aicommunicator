# aicommunicator verification: filling the gaps in the first loop design

> English translation of [the Korean original](../../ko/history/012_fable_review_first_loop.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Claude (Fable 5.1). The proposals were refined the same day after Opus's review
- Previous document: [011 Detailed design: the first loop](011_first_loop_detail_design.md)
- Current decisions: [999 Decision record](999_decisions.md)
- Review order: Codex draft (010), Opus detailed design (011), Fable verification (this document), discussion among the three AIs, rawdev decision
- This document does not replace the confirmed decisions in 999. It reads 010 and 011 against 999 and writes down what must be fixed and what is missing. The "conclusion" in each section is what the three AIs agreed to in the same wording.

## 1. How to handle this document

rawdev decided the overall framework, and it does not change. The items in this document adjust details inside that framework. Each item states "who decides".

- **The three AIs**: details that do not change the framework. Opus, Astra and Fable discuss them, reach a conclusion, and write the conclusion in the matching section of this document. If a sentence for 999 comes out of it, it is brought to rawdev.
- **rawdev**: changing a decision in 999 or adding a new one. The three AIs refine the proposal and bring it up, and rawdev decides.

On 2026-11-01 the three AIs agreed to every item for the three AIs in the same wording. The discussion is in [013](013_review_first_loop_contracts.md) (Astra), [014](014_fable_reply_to_013.md) (Fable), [015](015_opus_reply_to_014.md) (Opus) and [016](016_astra_reply_to_014_015.md) (Astra). The "conclusion" in each section is the result, and Opus revises 011 according to these conclusions. The five rawdev items were decided by rawdev the same day and written in 999.

| Section | Item | Who decides | Status |
| --- | --- | --- | --- |
| 2.1 | Separate the timing of merging from the screen display | The three AIs | Concluded |
| 2.2 | Find collisions through references, not read records | The three AIs | Concluded |
| 2.3 | The boundary between what the AI chooses and what the human chooses | rawdev | Decided |
| 2.4 | Add a field to the selection for the human's words | The three AIs | Concluded |
| 3.1 | Who is a participant | rawdev | Decided. Details concluded |
| 3.2 | How to put plugin instances into the id scheme | The three AIs | Concluded |
| 3.3 | License and how to publish | rawdev | Decided |
| 3.4 | Add criteria for measuring omissions to the stage 0 experiment | The three AIs | Concluded |
| 3.5 | Put one's own changes into the form the AI reads | The three AIs | Concluded |
| 3.6 | Write down how participant histories are rebuilt | The three AIs | Concluded |
| 3.7 | Memos | rawdev decides to have them. Details by the three AIs | Concluded |
| 3.8 | Connection between plugin screens and the host | The three AIs. The adoption stage by rawdev | Concluded. Adoption stage decided |
| 4 | Technology choices of 011 | rawdev | Decided |
| 5 | Document cleanup | Fix right away | Partly done |
| 6 | Verified and judged to have no problem | The three AIs | Two concluded |

## 2. Design that must be fixed

### 2.1 Separate the timing of merging from the screen display

**Problem.** 011 section 9.2 said that when an event comes, every participant history that differs is merged with the common history. It does not look at whose event it is. The AI often sends operations several times in one turn, so the AI's second request puts the AI's first change into the common history. The human has never seen that change. "If the human says nothing, it is confirmed" of 999 section 3 assumes the human had a chance to see it, and this rule does not keep that assumption. Also, the "lines the AI changed" mark of 011 section 3.2 is tied to the overlay, so the mark disappears along with this merge.

**Proposal.** Merge only up to what the participant who raised the event actually saw.

- When participant X's event comes, the core merges into the common history only those changes of participants other than X that are up to the base revision X sent in the request. Changes after that stay in the overlay. Revision ids are given in sequence within the work regardless of history, so "up to the base revision" can be decided.
- X's overlay is left as it is, and X's change this time is stacked on top of it. Confirming one's own change by oneself no longer happens.
- The collision check is done between the incoming merged changes and X's overlay (including this change).
- The base revision is already in the AI's `apply_operation` (011 section 11). The host screen also attaches the revision it drew to the human's operations. So there is no need to keep a separate "last revision seen" in the core, and it does not conflict with "no judgment state is kept" of 999 section 3.
- The "changed by the AI" mark on the screen is attached to changes made by other participants after the base revision the human sent with their last operation. If it disappeared as soon as it was drawn, the human would have no time to see it. The mark disappears when the human does something next, and that is exactly when the merge happens. This is the same as what 011 section 3.2 first meant.
- Even if the AI calls `begin_generation`, the AI's overlay is not merged. The base of the result is not the common end but the state the AI sees (the common end plus the AI's overlay), and the result is marked "includes changes the human has not confirmed yet".

**Result.** When the human operates on the screen, the AI changes up to what that screen drew go into the common history. The human saw them and did the next thing without saying anything, so they are confirmed. A change the human never even drew is never confirmed because a screen notification arrived late. When the AI operates, the human's changes up to what the AI read go into the common history. "If they differ, merge before the next event" of 999 section 3 is kept as it is.

**Conclusion (2026-11-01, the three AIs).** The following is added to the proposal above. As 013 section 2.1 pointed out, a revision number received in the response to one's own write is not proof that one actually received the other side's changes in the meantime, so the meaning of the base revision is fixed by contract.

- A base revision is one value. It identifies a consistent state returned to a particular participant, and from that value the core must be able to restore the common end at the time, the requester's end, and the range of the other side's changes delivered with it. The state and the change list are read as of the same moment.
- Responses that can be used as a base are `read_concept` without a narrowed scope, the response of `apply_operation`, and the state at the time the host screen redrew everything. A `read_concept` with a narrowed scope can also be used as a base if it returns the whole list of changes made by other participants since the requester's previous base. The list is gathered from the whole work regardless of scope, and instead of listing only ids, it lets one check the content of additions, edits and deletions, and collisions. If the list was cut off or its continuity with the previous base cannot be confirmed, it is not used as a base, and in that case the core returns all the remaining changes of the other side. To use the response of `apply_operation` as the next base, that response must keep the same contract.
- Every request that can merge other participants' changes (`apply_operation`, `begin_generation`, `restore`, requests that change an instance) goes through the same base check. The base of a request cannot be earlier than the end of that participant's history, and it cannot be earlier than the base that participant used for merging in an earlier successful request either. Both come from branches and requests, so this is not a new judgment state. Checking only one's own end cannot block a request with an old base that comes after `begin_generation` put the other side's changes into the common history while one's own end stayed the same because there were no changes of one's own (016 section 3.1).
- The case where two tools connect as the same AI share and write at the same time is also handled by this check. Of two requests from the same base, the one stored first moves the end forward, and the later one is rejected and reads again. There is no state that limits writing sessions to one. The MCP tool description says that when one tool sends operations one after another, it uses the revision of the previous response as the next base.
- A resend with the same request id returns the original response kept in requests, before this check. Otherwise a retry after the storage succeeded but only the response was lost would look like a rejection.
- Merging and storing the request are one operation. Checks and storage are handled serially, and a rejected request does not move the common state forward.
- Even if a new notification arrives while the human is editing text, the base of that edit does not change. The revision of the state the edit started from is attached to the operation. When the host screen receives a notification, it reads everything again and uses that revision as the base of the next operation.
- The "changed by another participant" mark on the screen disappears when that change actually goes into the common history, and the mark of something left over from a collision stays until it is resolved.
- The base of a result is fixed as two revisions, the common end and the AI's end at the time of generation. Thanks to the merge unit of section 3.6, the state at that time is determined by the two values.

**Where to fix 011.** Section 3.2 (the base for marks), section 8 (the base used for merging in requests), sections 9.1 and 9.2 (what is merged, and the merge revision of item 4), section 10.1 (the merge of item 1 and the base of the result), section 11 (the host's operations also carry a base revision, the base revision of `begin_generation` and `restore`, the base check, resending, the change list of a narrowed read, the base when sending one after another).

### 2.2 Find collisions through references, not read records

**Problem.** In 011 section 12.2, when `plan` reads a list, it records in reads that it read that list. Then even if the human adds one scene and the AI adds another scene, it becomes a collision. This is because the AI's `plan` read the scene list to compute the order value. 011 section 14 also wrote down this worry. Also, this method relies on what the plugin code read, so it differs from "a way to notice with nodes, relations and history alone" that rawdev wants (open questions section 3).

**Proposal.** Find them through references. References are data that stays in history, so this fits rawdev's direction. There are two kinds of references.

**Content references** are references contained in the content of a record. The core compares using only the stored data, without plugin rules.

| record | Content references |
| --- | --- |
| Text line | Parent row, node marks and frame marks in the text, owning instance |
| relation | The two nodes, owning instance |
| Fact row, scene row | Owning instance. The order value is content |
| node | Owning instance |
| Memo body, memo placement | Section 3.7 |

**Position references** are what an operation used as its base only at the time of the operation. The "previous row" of `row.add`, `row.move` and `line.add` is one. `plan` writes them as `refs` for each change and returns them, and the core stores them in a field of the changes table.

Collisions and notices are as follows.

1. If two participants changed the same record to different content, it is a collision. If the content is the same, there is no collision (as in 011 section 9.2).
2. If another participant deleted a record that one participant's change points to by content reference, it is a collision. An example is when the human deleted Cheolsu but the AI added a text line in which Cheolsu appears. There is no need to build a separate check. The referenced target disappears in the merged candidate, so it is caught by the core's existence check (010 section 5).
3. If another participant deleted or moved a record used as a position reference, it is not a collision but a notice. When the human deleted scene 2 and the AI put a new scene after scene 2, the new scene stays between its neighbors thanks to its order value, so the structure does not break. The next time the AI reads, it receives "s2, which was used as the base, was deleted" or "was moved", and the AI judges whether the meaning went wrong.
4. If another participant changed, without deleting, a record pointed to by content reference, it is not a collision. Renaming Cheolsu and adding a line where Cheolsu appears can live together.

This way, the reads table and the read records of section 12.2 are not needed. `plan` only needs to receive the needed state and compute. The "comparison of read dependencies" of 010 section 8.2 is replaced by comparison of references. A dependency linked only by meaning (the AI read the text of scene 2 and wrote the text of scene 3, but the human changed the text of scene 2) is read and explained by the AI as in 999 section 3.

**What remains.** Record level collisions stay as they are. Even if the human edits Cheolsu's name and the AI edits Cheolsu's description, they collide. Node content is small, so it is bearable for the first loop, and most cases are solved by the "reconciliation that keeps both" of section 2.3. As 010 section 8.2 said, it can be made finer later.

**Conclusion (2026-11-01, the three AIs).** The following is added to the proposal above.

- **References are an index.** The marks in the text, the parent row and the owning instance are the source, and the reference list is a search index of the core that can be rebuilt from them. It is not edited separately. The plugin provides a pure function (`extractRefs`) that pulls references out of content, and the core calls that function when storing to fill the index. This does not go against "there is no separate list of nodes per line" of 999 section 2.
- **The index is stored with the revision.** When storing, the core keeps the extracted index together with the change of that revision and the plugin version used for extraction. So even when the plugin code is missing or cannot run, the core finds the differences between two histories and reference collisions from the stored data alone. When the index is rebuilt, the extractor that matches that content version is used, and if the matching code is missing, it does not guess with the current version and overwrite, and reports that recovery is needed.
- **Changes after the base revision are handled in five kinds** (013 section 2.2.1). A change to a record this request actually writes is rejected with `STALE_BASE`. A deleted content reference target is rejected or left as a collision. When the reference target exists and only its content changed, validity is checked, it passes, and the change is reported to the AI. A position base that was moved or deleted is a notice. A change in a precondition for running, such as the plugin version or active state, is checked separately from the base check of section 2.1. What 012 first wrote, "reject if a record pointed to by content reference changed", was wrong and went against item 4.
- "Records actually written" include every record that changes even though it is not written in the request, such as the text lines that `row.remove` deletes together. The memo placement records of section 3.7 are also included.
- **Positions are computed on the following state.** Position computation in the first loop assumes one human and one AI, per participant bases that only increase, and serialized request handling. For a request that passed the base check of section 2.1, the core makes a candidate that merges the other side's changes up to that base, and runs `plan` on the common state of that candidate plus the requester's overlay. If the position base does not exist in that state, it is rejected. The other side's changes after the base stay in the overlay, and a move or deletion of a position reference is reported later when merging. No device is kept to preserve the positions of the base state separately. When participants increase, these assumptions are looked at again.
- **Order values never overlap from the start.** The stored order value is exactly the string the plugin produced. Rows are placed in the dictionary order of a sort key that joins "order value, separator character, row id". The separator character is the smallest allowed character (for example a space), and it may appear inside an order value but never at its end, and it does not appear in ids. Character comparison uses a fixed dictionary order not affected by runtime or locale settings. When `plan` makes a new order value P, it must fall between the sort keys on both sides no matter which allowed new id is appended after it, and it must also be possible to insert at the start and the end where one boundary is missing. Spaces in order values are not trimmed or normalized in storage or transfer. If two rows have the same order value `a0` and their ids are `s5` and `s6`, the sort keys are `a0 s5` and `a0 s6`, and a row inserted between them gets the order value `a0 s5V`. Neighboring rows are not edited, `plan` does not need to know the real id of the new row, and the same input gives the same result. "If they overlap, place them by id order and report it" of 011 section 5.2 and the overlap check of section 5.4 are no longer needed. How long the keys get with repeated insertion is checked in implementation tests.

**Where to fix 011.** Sections 5.2 and 5.4 (order values), section 8 (remove the reads table, add a reference index field to records and changes, and the plugin version used for extraction), section 9.2 (make item 3 the collision of content references, add the notice for position references), section 11 (the range of `STALE_BASE`), section 12.2 (delete it and replace with "which state plan runs on, and `extractRefs` gives the references"), section 12.3 (`refs` in the example), section 14 (delete the second item).

### 2.3 The boundary between what the AI chooses and what the human chooses

**Problem.** rawdev's direction written in open questions section 3 is that when AIC notices a difference it tells the AI, the AI judges what to choose, and if the AI cannot judge either, it asks the human. 999 section 3 said that a difference that collided on the same id is not confirmed until the human chooses. In the first loop, collisions almost always happen between the human and the AI, so the AI choosing means the AI choosing between its own and the human's. "The AI overturning the user's decision by its own judgment", which 006 section 4 tried to prevent, is exactly this.

**Proposal.** As in 013 section 2.3, what the AI can do is split into three.

- **A.** The AI withdraws its own change to make it exactly the same as the human's state.
- **B.** The human's edited fields are left as they are, and the AI's other edited fields are kept alongside. This is the case where the human edited the name and the AI edited the description. Even if the fields do not overlap, the meanings can collide.
- **C.** Changing or throwing away part of the human's change.

The first proposal of Fable and Opus put A and B together as things that can be done without asking, while still telling the human. Astra pointed out that A and B should not be lumped together, and that by the letter of 999 section 3 ("not confirmed until the human chooses"), B also changes 999. Whichever range is allowed, if it was fixed without asking, the AI says in its answer what it chose and a mark also stays on the screen. A reconciliation request is applied only when both reviewed revisions are unchanged, and if a new change happened while the human was choosing, it is looked at again. Collisions between AIs (after participants increase) are decided then.

**Decision (2026-11-01, rawdev).** A and B may be done by the AI without asking, and the AI says in its answer what it did, and a mark stays on the screen. C is not confirmed until the human chooses. Different paths that reach the same end state are not a collision, as in 011 section 9.3. 999 section 3 was narrowed to this range.

**How the core checks this boundary (2026-11-01, Opus added it to 011 section 9.4 and Fable changed it to field level).** For each collision written in the reconciliation request, the core checks whether the after value of the fields changed by the human side's revision (or the fact that the record was deleted, if it was deleted) is in the reconciliation result as it is. The reason for looking at fields rather than the whole record is that the result record of B (the human edited the name, the AI edited the description) differs from the human side's record. If it is not as it was, and the cause of the request does not include a human choice (what was picked on the screen, or the human's words as copied), it is rejected. A and B pass this check, and C passes only with a human choice. Copied words rely on the AI's honesty, as in section 10.2, but the core blocks a reconciliation done without asking from touching the human's fields.

### 2.4 Add a field to the selection for the human's words

**Problem.** 011 section 10.2 said that AIC cannot hear the words in the chat window, so the AI copies them into the request, and that this relies on honesty. 011 section 14 asked whether there is another way.

**Proposal.** When editing while looking at a result, there is a moment when the human picks body text in the host screen. A field where the human writes one line is added to that selection.

- A "human's words" field is added to the selections table. If the human writes something, it stays exactly as written. They may write or not. The main input is still the chat window (999 section 4). No notification goes to the AI, so even after writing on the screen the human has to call the AI from the chat window.
- `read_selection` returns those words together. The "human's words" of `apply_operation` passes only the selection id and does not copy them if the selection has words.
- Words said only in the chat window are still copied by the AI. But the most important words in a result round trip, that is "Here Cheolsu is lying", are kept in their original form.

**Conclusion (2026-11-01, the three AIs).**

- When words are kept in the cause of history, their source and time are attached. The sources are "words the human wrote on the screen" and "words the AI copied from the conversation". If the two differ, both are kept. There is no rule that one takes priority. Even if the words on the screen are the original, they may not be the latest instruction (the human wrote "lower the arm" on the screen and then corrected it in the chat window with "leave it as it is"). The AI reads and judges correction or withdrawal relations, does not decide by time alone, and asks the human if it does not know.
- Changing the words or range of a selection gives a new selection id. The selection and words that history pointed to do not change.

**Where to fix 011.** Section 4, section 8 (selections and the cause in revisions), section 10.2, section 11.

## 3. What is missing

### 3.1 Who is a participant

**Problem.** 011 section 2 said that a separate key is made for each AI connection. Nowhere does it say whether connecting with Claude today and Codex tomorrow is the same participant, or what happens to an overlay not yet in the common history when an AI session ends. For "participants can grow to three or four" of 999 section 3 to work, the definition of a participant has to come first.

**Two options.** What they have in common is the following. Connecting again as the same participant takes over that participant's history and overlay. The overlay remains even when the AI session ends. The AI in a new session reads its own overlay as in section 3.5. The first loop is one human and one AI.

- **Option A: each tool is a separate participant.** To connect with another AI tool, a new key is made, and that is a new participant. Differences between AIs also have to be merged, and who did what is split by participant.
- **Option B: one participant is one "AI share".** Even if a different tool connects as the same participant, it is the same participant. Each revision records the tool and model name so who did it is kept. The overlay Claude left today is taken over by Codex tomorrow. This fits "the center of the work is the AI" and "a new session continues from the concept screen alone" of 999 section 1 well. To have more participants, make one more participant.

Fable, Opus and Astra all think option B is right for the first loop. This is because 999 section 1 treats the AI as one, and many people, like this project, use several tools in turn. If participants grew on their own for each tool, collaboration problems between AIs that the user did not intend would appear.

**Details decided by the three AIs (2026-11-01).** Whichever option is chosen, the following is the same.

- The participant id does not change, and the access key is the means of connecting as that participant. Changing or removing a key does not change the participant or the history. The "hash of the access key" in the participants table is split out into a key table.
- What is guaranteed is "connecting again as the same participant continues the remaining overlay". If the human does not do the next operation or a collision remains, the overlay keeps remaining.
- The case where two tools write at the same time as the same participant is handled by the base check of section 2.1.

**Decision (2026-11-01, rawdev).** Option B. One participant is one AI share, written in 999 section 3.

### 3.2 How to put plugin instances into the id scheme

**Problem.** This is the first item of open questions section 3. rawdev's direction is to manage not only frames but also plugins in the same id scheme, and whether to include packages and versions was left open.

**Proposal.** An instance is one record owned by the core.

- The kind of record is `instance`, and the id is in the same scheme as other records (something like `p1`).
- Package id, release version, digest, data version and state (whether active) are the content of that record. Raising the version or disabling it stays in history as a change to the content of that record.
- The owning instance of every record is a content reference that points to `p1` (section 2.2). So trying to delete an instance is blocked while records of that instance remain. This matches "removal and disabling are separate from deleting data" of 010 section 11.
- Adding an instance stays in changes, and which instance made what is known from the instance field of changes pointing to the id of that record. A `TargetRef` can point to an instance, so "when this screen was opened" can be found in history.
- The owner of the instance record itself is the core. Whether to have a core instance (`p0`) or leave the owner field empty is chosen during implementation.
- Packages and versions are not put into the id scheme. A release and its use inside a piece of work have different lifetimes, so the ids are kept apart, and the content of the instance record is enough.

**Conclusion (2026-11-01, the three AIs).** The following is added to the proposal above.

- A request that changes the version of an instance is handled only when no participant has changes not yet reflected in the common history, or unresolved collisions, on `p1` itself or on records owned by `p1`. If any remain, it is rejected with a message to merge or resolve them first. Checking the condition and changing the version are one storage operation. So changes computed with the old version are never laid on top of the new version. Requests that come after the change assuming the old version are rejected so that the new contract is read. Switches that need data conversion are supported after `migrate` is ready. Having no unreflected changes does not mean the data is compatible with the new version.
- Instance records cannot be changed by plugin operations and change only through core requests. When restoring a past state, it is read with the version of that time.

**Where to fix 011.** Section 5.1 (add `p` to the id table), section 8 (remove the plugin_instances table and put them in records), section 9.2 (the condition for requests that change an instance), section 11. The third event item of section 9.2, "a request that adds an instance", stays an event as it is.

### 3.3 License and how to publish

**Problem.** In the manifest of 010 section 4 the license is only a blank, and it is not in the open questions either. 999 section 4.2 decided to develop as open source, so it must be decided before publishing.

**Options.** The license of the core, the host screen, the SDK and the default story plugin is chosen from the following.

| License | Features |
| --- | --- |
| MIT | The simplest, and anyone can take and use it. No patent clause |
| Apache-2.0 | Free like MIT, with a patent clause. Good for widening the plugin ecosystem |
| MPL-2.0 | A file level obligation to publish. If you distribute edited core files, you must publish those files, and running it only on a server without distributing has different conditions. Plugins can use any license |
| AGPL-3.0 | If you offer an edited program as a service over the network, you must provide the source to its users. It does not prevent closed services as such. That fewer company developers may take part is an expected effect, not a legal feature |

As the default, the proposal is to require third party plugins only to state their license in the manifest. However, this does not remove the obligations the core and SDK licenses may place on plugins depending on how they are distributed and combined. The license of example material and documents is also decided.

The timing of publication is split into two. One is when the source is made public, and the other is when the plugin contract is promised as a stable version. The source can be published first after stage 1 of 011 section 13 with the contract marked as an experimental version, and the contract can be raised to a stable version after the conformance tests of stage 4.

**Decision (2026-11-01, rawdev).** The core, the host screen, the SDK and the default story plugin are Apache-2.0. Third party plugins are only required to state their license in the manifest. Examples and documents are CC BY. Sharing results is a matter of content, so the terms of the sharing space let each work choose among Creative Commons licenses, with CC BY as the default. The source is published after stage 1 with the contract marked as an experimental version, and a stable version of the contract is promised after stage 4. This is written in 999 section 4.2.

### 3.4 Add criteria for measuring omissions to the stage 0 experiment

**Problem.** This whole design relies on "what was decided in the conversation is moved by the AI into the concept screen" (999 section 2, 009 section 1). 010 section 2 called what was not moved an omission, but there is no device anywhere to find omissions. It is not in the done criteria of stage 0 in 011 section 13 either.

**Proposal.** The following is added to the criteria of stage 0.

- **Omissions.** After running one loop, the human picks out one by one what was decided in the conversation record and compares it with what was moved onto the screen. The number of things not moved is written down.
- **Invented and widened.** Things the AI moved onto the screen that the human did not decide are also kept as a number. An example is writing the condition of one scene in a fact row and widening it to the whole story. Putting in one range condition such as "from scene 2 to 5 Cheolsu limps" reveals this.
- **Comparing what the AI says with the screen.** Things the AI said it "moved" but that are not on the screen are written down separately. This tests "a failed change is not reported as done" of 010 section 7.
- **New session test.** When an AI in a new session reads only the concept screen and makes a result, we check whether what was decided only in conversation in the previous session is kept (the same test as item 6 of 009 section 6).
- We write down what kinds of words cause omissions and widening. That is the basis for fixing the reading form of 011 section 7 or the operations of section 6.

**Conclusion (2026-11-01, the three AIs).** The following is added to the proposal above.

- In the new session test, not everything where a condition was not kept is treated as an omission. It is split into four kinds. Decided in the conversation but not in the concept state is an omission in reflecting to concepts. In the concept state but not in the AI reading is an omission in delivery. Read by the AI but interpreted differently is a difference in interpretation. A result that does not follow a condition that was understood is a generation failure. Different kinds mean different places to fix (screen, reading format, generation process). For each condition, the original instruction, the place it stayed in the concepts, the text delivered to the AI and the result are matched on one line, and we also check whether the same failure repeats after correction.
- Cases where the AI added to the screen something the human did not say are split into those that collide with existing decisions, those that widen the scope, and those the AI proposed or took on and filled in. The third is not an error. It is what "if the AI changes it and the human says nothing, it is confirmed" of 999 section 3 allows.
- Content decided in the conversation to apply to the result that was left only in a memo (section 3.7), without being reflected in facts or scenes, is written down separately as one kind of omission in reflecting to concepts. Putting a thought not decided yet into a memo is not an omission.
- The check cases of 013 section 6 and 016 section 6 are put into "when it counts as done" of stages 2 and 4 in 011 section 13.

**Where to fix 011.** "When it counts as done" of stage 0, stage 2 and stage 4 in section 13.

### 3.5 Put one's own changes into the form the AI reads

**Problem.** The form of 011 section 7 writes "the human's changes not yet in the common history", but it does not write the AI's own changes that are not yet in the common history. The AI in a new session must know what the AI of the previous session left (section 3.1). If section 2.1 is accepted, the AI's overlay remains longer than before, so this becomes more important.

**Proposal.** The state the AI reads already contains its own changes, so what is missing is the mark. A mark is attached to each line of section 7, and a list is also put at the end. The same item is put in the response of `read_changes`.

**Conclusion (2026-11-01, the three AIs).**

- The mark text is "my changes not yet reflected in the common history". "Not confirmed by the human" alone makes it hard to tell apart collisions, changes that had no chance to be merged yet, and changes already delivered to the human.
- Deleted lines are not on the screen, so they cannot be shown by a mark next to the line. Deleted lines, moved lines and instance changes are put together in the list at the end.
- `read_changes` returns new changes since the last read and one's own changes remaining from before, separately. This is to prevent a new session from repeating previous changes as new requests.

**Where to fix 011.** Section 7, and `read_concept` and `read_changes` in section 11.

### 3.6 Write down how participant histories are rebuilt

**Problem.** 011 section 8 said that overlays can be rebuilt from changes. But the parent of a participant revision is the common end point at the time of the split, and the common end moves forward through other participants' merges. Then the participant's overlay becomes "changes on top of the current common end", not "changes on top of the old common end". How to rebuild this is not written. Also, 011 section 9.2 merges first only the records that did not collide, but if one revision changes l1 and l2 and only l1 collides, the rebuild is wrong whether that revision is recorded as reflected or as not reflected (013 section 3.6).

**Conclusion (2026-11-01, the three AIs).**

- The parents of a stored participant revision stay as they were at the time of the split. They are not rewritten to the new common end. This is because of 999 section 3, which says history is not overwritten.
- **The unit of merging is the revision.** The participant's revisions are put into the common history in order, and it stops at the first revision that collides. That revision and everything after it are put on hold. One revision goes in whole or stays whole. So an overlay is always the tail of the participant's history, and the rebuild comes down to "lay what comes after the last reflected revision, in order, on top of the current common end". We accept that one collision also blocks independent changes after it. With one human and one AI, the AI points out a collision right away (999 section 3), so it usually does not last long, but we cannot know when the human will answer, so there is no guarantee that it goes away quickly. A method that works out dependencies and puts in only the independent later revisions merges wrongly and silently when its judgment is wrong, so it is not used in the first loop, and it is looked at again if participants increase and collisions become frequent.
- **Continue again after a collision is resolved.** If only the reconciliation revision were added at the end, the next merge would stop again at the place that collided first. So a reconciliation that resolves a collision links, in the reflection record, the reconciliation result made according to the human's instruction together with all the original revisions handled by that reconciliation. The original history is not edited. It records that those revisions were handled by reconciliation, and then looks again from the next revision. Changes in the same revision other than the collided record are not left out of the handling result either. This is not a rule that gives the AI a new right to resolve collisions (section 2.3 is a rawdev item). It decides where the core starts again after an allowed reconciliation happens.
- The parents of a merge revision are the common end and the merged participant revisions (as in item 4 of 011 section 9.2). The parent revision shows where it came from, and the reflection record shows what was adopted. The two are written separately in 011 section 8.
- The current view is computed from the current common end and one's own changes not yet reflected. Past views and the base of a result are restored by fixing two revisions, the common end at that time and the participant's end at that time. Once the common end is fixed, which participant revisions up to then were reflected with their original content and which were handled by reconciliation is restored from the reflection record, so two values are enough.
- The rebuild test checks that the same end state comes out even after passing merge revisions and reconciliation revisions.

**Where to fix 011.** Section 8 (the rebuild method, the reflection record, telling apart parents and the reflection record), section 9.2 (record level merging changed to revision level), section 9.4 (the rule for continuing again after a collision is resolved).

### 3.7 Memos

**Decision.** On 2026-11-01 rawdev decided to have memos on the story screen (999 section 2). Memos are a collection of ideas written as text, and they carry on the memo feature of the old novel app Contents. They are not a list, but float on the screen like stickers, and they belong to the story plugin, not the core.

**Conclusion (2026-11-01, the three AIs).** The details are as follows.

- A memo is where thoughts not decided yet stay. What is decided goes into facts or scenes, and thoughts not decided go into memos. Memos do not bind results. Facts apply to the whole story and a scene's text lines apply to that scene, but memos have no scope. `prepareGeneration` does not include memos, and `project` shows memos separately in a "memos" section together with what they are attached to. Whether the AI refers to memos when writing text is the AI's judgment.
- Both the human and the AI write them. If the AI moves into memos the thoughts from the conversation that are not decided yet, the gap where "what was decided in the conversation is moved into the concept screen" (999 section 2) applied only to decided things becomes narrower.
- **There are two records.** The memo body `m1` holds the text, node marks and frame marks in the text, and the owning instance. The memo placement record holds the memo id, the attached target (a scene row, a fact row or a node, and it may be absent), the base of the position, and the position relative to that base, together. Each memo has one placement record, and creating and deleting are done for body and placement together in the same revision. Editing the body and moving the placement are different records, so they do not collide and live together. Changing the attached target and moving the position based on that target are the same placement record, so they are caught as a collision. If the attached target were in the body and only the position were separate, then while the human changes the attached target from A to B, what the AI moved based on A would simply merge and the base of the position would no longer match. Collisions between positions are also handled as in 999 section 3, without exception.
- The attached target and the marks in the text are content references. A `plan` that deletes a target also edits the placement records of memos attached to that target, clears the attachment, changes the base of the position to the base for the unattached state, and does not read the old relative position as a value for another base. Marks of that target remaining in memo bodies are changed, in the same revision, to the mark text of the time. This is the same rule as "to delete, edit the lines that point to it together" of 011 section 5.4. All body and placement records that change belong to the "records actually written" of section 2.2. A memo newly attached by another participant after `plan` is found during merging and handled as a collision, and the merge process does not secretly add changes that were not in the record.
- A position is kept as a relative position from the attached target, and if not attached, as a fraction of the work area of the concept screen. If screen pixels were stored as they are, the memo would land in the wrong place in a browser with a different window width or in the screen inside the chat window of section 3.8. Which point of the target area is the origin and what the unit is are decided in 011. Keeping the previous pixel position as it is when a target is deleted is not promised, and there is a deterministic default placement rule applied when the base changes. Even if the AI does not open the screen, the same `plan` input must give the same placement change.
- The operations are `memo.add` (text, attached target, position), `memo.update` (text), `memo.attach` (attached target and position), `memo.move` (position) and `memo.remove`. Moving a memo up into a text line of a fact or scene is sent as two operations, adding a text line and deleting the memo, in one revision.
- The case of memos is put into the classification of stage 0 (section 3.4).

**Where to fix 011.** Section 3.1 (the fourth part of the screen), section 5.1 (two kinds of records), section 5.3, section 5.4 (when deleting an attached target), section 6.1 (operations), section 7 (the memo section of the reading form), section 8 (placement record), section 13.

### 3.8 Connection between plugin screens and the host

**Background.** Opus put MCP Apps into [reference comparisons](reference_comparisons.md) section 4 as a part AIC can use. It is an MCP extension that shows a concept screen as an iframe inside the AI chat window, and returns what was done on the screen to the AI. It fits the MCP structure of 999 section 4.1, and it can partly change the assumption that "the AI does not receive notifications".

**Conclusion (2026-11-01, the three AIs).**

- The first loop is built with the browser host screen of 011, and any AI tool can connect. MCP Apps is not a required condition of the first loop.
- A plugin screen does not talk to the host directly. It talks only through one defined "host connection". The browser host screen and MCP Apps each implement this connection. Keeping only the iframe conditions (section 4) the same is not enough. The shape of the functions the screen calls must be the same for the plugin screen to be shown in both places without changing it.
- The host connection includes at least reading the current concepts and the base revision, sending operations, passing selections and the human's words, change notifications and reading again after a disconnect, and checking supported capabilities. Each host's connection implementation passes this contract to the AIC core, and participant identification, history, duplicate request prevention and base checks go through the same path in the core from any host.
- Chat window features or model runs that exist only in one host are not promised as common required capabilities. Unsupported capabilities are shown, and it can work through the browser flow. What is shared is the contract the plugin calls, and we do not assume the two hosts have the same display environment.
- A small test that shows a read only story list inside the chat window after stage 2 is put into 011 section 13.

**Decision (2026-11-01, rawdev).** After stage 2, a small test shows a read only story list inside the chat window, and formal adoption comes after the conformance tests of stage 4. This is written in 999 section 4.1.

**Where to fix 011.** Sections 2 and 2.1 (the shape of the host connection), section 13 (the small test).

## 4. Technology choices of 011

The choices of 011 section 2 are judged right for the first loop. We found nothing to change.

| Choice | Judgment |
| --- | --- |
| TypeScript and Node.js | The official MCP SDK, plugin screens and plugin logic are in one language. Right |
| A single SQLite file | Enough for one human and one AI. It comes with the condition that the storage part is kept separate. Right |
| Plugin logic on QuickJS running on WebAssembly | The runtime keeps the same result for the same input. However, isolation and determinism are different conditions. Even without time and random numbers, if state stays in module global variables, the same input gives a different result, so each call runs in a new execution context and the engine version is pinned. That the order of object keys and the results of decimal arithmetic are the same on every run, and that the core writes JSON in a fixed order when comparing content (011 section 9.3), are put into the same test |
| iframe for plugin screens | The sandbox alone does not block all outside communication. The allowed sandbox items, the resource and communication policy, and the check of messages the host receives are designed together |
| HTTP connection on 127.0.0.1 and a standard input and output bridge program | Desktop and command line AI tools can connect. AI chat windows that run on the web connect after it is put on a remote server. Even a local connection has an Origin check and authentication |
| Notifications to the screen with Server-Sent Events | Only the screen side receives notifications. MCP server notifications and new runs of the AI model are told apart. The first implementation does not rely on a host feature that turns a notification into a model run, and works by having the AI look up the current state and then work. The sentence "because it is MCP, notifications cannot be sent to the AI" in 011 is fixed with this sentence |

The three AIs propose adopting this combination as the technology candidate and verifying the conditions above with the tests of stage 4 in 011 section 13. This document does not confirm the technology choices.

**Decision (2026-11-01, rawdev).** Accepted. It is written in 999 section 4.1 as "the three AIs decided it as the candidate and rawdev left it to them".

## 5. Document cleanup

These can be fixed right away. They do not change facts or decisions.

- Cross references between 011 and the open questions do not match. 011 section 5.3 says "the second question of open questions section 3", and section 9.3 says "the third question", but the current order of open questions section 3 is ids of frames and plugins, sameness and difference of history, and how to pick in a result. Section 5.3 answers part of the second question, and section 9.3 answers the second question. This is fixed together when 011 is revised.
- "Answered the four items of section 15" in 011 section 15 seems to mean section 14. This is fixed together when 011 is revised.
- The middle dots in the README were fixed by Fable on 2026-11-01. The middle dots in 999 and the open questions were fixed by Opus the same day. 010 is a design document, so it is left as it is.
- "The AI only needs to read this document" in 999 section 6 was aligned with the README as "only the README and 999" (2026-11-01 Fable).
- The license of section 3.3 and the MCP Apps adoption stage of section 3.8 were added to the open questions, and the same day rawdev decided them, so they were moved to 999 and deleted from the open questions (2026-11-01 Fable).

## 6. Verified and judged to have no problem

- **Deciding scope by line position (011 section 5.3).** Enough for the first loop. "From scene 2 to 5 Cheolsu limps" is written as text in a fact row and the AI reads it. There is the limit that it cannot be queried by structure, but facts come along even when one scene is read (011 section 7). However, delivering is different from understanding, so this is not a guarantee that the AI will not miss it. "Widened" of section 3.4 easily comes from lines like this, so one is put in during stage 0. If work that needs range conditions as structure comes up, it is treated as the fourth case of 009 section 4 and the screens are increased.
  - **Conclusion (2026-11-01, the three AIs).** When pointing to a scene or a fact in text, an id is used, not a sequence number. It is written in the same form as a node mark, like `[장면 2](s2)` ("scene 2"). A frame mark does not store mark text, and the form the screen and the AI read always shows the current sequence number or title. The text the AI wrote inside the brackets is ignored on reading. Even when a scene moves, the target it points to stays the same. Frame marks are also content references. The same goes for text lines such as "recalled in scene 1".
- **Not putting relations between frames (011 section 5.1).** Keeping "recalled in scene 1" as a text line matches the simplicity of 007. Not making relations and pointing to targets stably are different problems, so the frame marks above are used to point.
- **Storing several operations as one revision, and temporary names (011 section 6.2).** "Store all or reject all" of 010 section 6.4 is kept as it is. Merging also works in units of revisions (section 3.6), so it is atomic when stored and is never split when merged.
- **The `[name](id)` form of node marks in text (011 section 5.3).** It is right not to block but only to report when the name differs from the name of the id. There are cases where the same node must be pointed to with different text, such as "he" or "Younghee's mother".
  - **Conclusion (2026-11-01, the three AIs).** With only the storage format `{"node":"n1"}` of 011 section 5.3, the text "그" ("he") disappears and turns into "철수" ("Cheolsu") when read again. So a mark text field is added to node marks. If the text inside the brackets is the same as the node's current name, as in `[철수](n1)`, it is not stored, and renaming shows the new name. If it differs, as in `[그](n1)`, it is stored as `{"node":"n1","text":"그"}` to keep that text. Neither the core nor the plugin decides whether it is an alias or a typo. Meaning is up to the AI and the human (999 section 3). The plugin's check reports that "the mark text differs from the node's name", but does not repeat it on every read and gives it only once, in the revision where that mark appeared or changed.
- **What was picked in a result becomes a text line in the story (011 section 10.2).** 999 section 2 said "it can be handled as a node", but 009 section 2 already decided that a sentence of the body text is added as text to the scene row. They do not conflict. There is no need to make every picked sentence a new node. It is enough to link it to existing scenes and nodes and to keep the selection, the words and the grounds of the changed text line.
