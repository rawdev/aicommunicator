# aicommunicator review: 017 module design

> English translation of [the Korean original](../../ko/history/018_fable_review_module_design.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Claude (Fable 5.1)
- Reviewed: [017 module design: stage 1 of the first loop](017_first_loop_module_design.md)
- Compared against: [011 detailed design](011_first_loop_detail_design.md), [012 verification and conclusions](012_fable_review_first_loop.md), [999 settled decisions](999_decisions.md)
- This document compares 017 with the conclusions of 012 and the body of 011, and writes down where it deviates and what is missing. It does not change decisions. Opus reflects the fixes in 017.
- On 2026-11-01 Opus reflected all seven places in section 3 into 017, and said it had no objection to the two confirmations in section 4. One line was added to 011 section 11.1 saying that an `apply_operation` with no operations is rejected with `INVALID_INPUT`. The same day Fable confirmed the changes.

## 1. Overall judgment

The module split of 017 follows the boundaries of 011 as they are, and it is clear which module each conclusion of 012 goes into. The four below are what Opus asked to be checked in particular, and I judge all of them right.

- **Where the policies live.** Putting the conflict scope of 999 section 3 in `checkResolution` alone, the base check in `checkBase` alone, and the shape of participants in auth alone is right. However, the conflict scope exists in two places, where the core blocks it (`checkResolution`) and where the AI is told about it (the tool description wording in mcp-server), so both are written together in the table of section 11 (the sixth item of section 4).
- **Conflict judgment.** merge judging only from `canonicalJson`, the reference index and the position references in changes, without calling the plugin, is exactly 011 section 9.3 and rawdev's direction.
- **Calling plugins inside the transaction.** Right. Node is single-threaded and SQLite access is synchronous, so even if the plugin is called outside the transaction, this program cannot do anything else meanwhile. So it is better to keep it inside the transaction, which keeps "if rejected, nothing remains" simple. Set a small time limit per call (a few seconds), and also write down an upper limit for the plan, validate and extractRefs of one request combined. Look at this again when it goes on a remote server and there are several works (011 section 2).
- **The merge test in stage 1.** Since the screen only reads, it is right for a test participant to create person-side changes through the HTTP API. However, it conflicts with the host-server description in section 2.2, so it is fixed in the fourth item below.

## 2. Result of comparing with the conclusions of 012

| 012 | Place in 017 | Judgment |
| --- | --- | --- |
| 2.1 contract of the base revision, base check, resend, serial processing | engine's `checkBase`, items 1 and 2 of section 6, store's transaction, reads' `base` | Included. "Empties base" in reads is the second item of section 3 |
| 2.2 reference index, `extractRefs`, five kinds of handling, order values | refindex, items 4 and 5 of section 6, plugin-sdk's `orderBetween` and `sortKey` | Included |
| 2.3 decisions and the core's field-level check | engine's `checkResolution` | Same sentence as 011 section 9.4 |
| 2.4 the words field of a selection | generation (stage 3), protocol's `sendSelection` | Only the table and interface are set up. Right |
| 3.1 participants | auth | Included |
| 3.2 instance records and the condition for changing versions | engine's `changeInstance`, section 7 | The condition is not written. Third item of section 3 |
| 3.4 stage 0 criteria and cases to check | sections 8.2 and 8.4 | The 15 cases are split across modules and stages. The second row is the first item of section 3 |
| 3.5 marking one's own changes | reads passes `mine` to `project`, the split in `readChanges` | Included |
| 3.6 revision-level merging, application records, resuming, restoring with two revisions | merge, history's `appendCommonRevision` and `pastView` | Included. The comparison targets are the fifth item of section 3 |
| 3.7 memos | in plugin-story from stage 1 | Included |
| 3.8 host connection | protocol's `HostConnection`, host-ui | Included |
| 4 technical conditions | plugin-runner, section 8.3, auth's Origin check | Included |
| 6 frame marks and the display text field | plugin-sdk's `parseMarks` and `formatMarks` | Included |

## 3. Places to fix

1. **The second case of section 8.2 cannot be made with `restore`.** The case in 016 section 3.1 is when `begin_generation` put the other side's change into the common history but made no revision of its own, so its own end stays the same. `restore` leaves a new revision in its own history that rewrites past content (011 section 9.5), so its own end moves forward, and then it is blocked by the first condition of `checkBase` (own end) alone, so the second condition (the base used for merging in an earlier request) is not tested. To test the second condition in stage 1, there must be an event that makes no revision of its own. There are two ways. One is to use, in the engine's module test, a fake event that calls only `mergeUpTo` and leaves the base in requests. The other is to define an `apply_operation` with no operations as "a request that merges up to the base but makes no revision of its own". The second way is useful as a means for the AI to say "I have seen up to here", but it adds a meaning not in 011, so I recommend using the first way in stage 1 and pushing the end-to-end case to stage 3. How requests with no operations are handled is written in one line in 011.
2. **"Empties base" in reads conflicts with 011 section 11.2.** 011 said the list is not cut, that the side that receives a cut list does not use it as a base, and that then the core returns all remaining changes of the other side. If the core cuts it on its own and empties `base`, the AI must call a full read again, but that response is the same size, so it does not resolve anything. Fix it to: whether a narrowed read or a full read, `othersPending` is never cut and `base` is always given. The response growing is not a size to worry about in the first loop, and if it grows, the method of 011 is to read in parts with `read_changes`.
3. **The condition for changing an instance version is not in engine.** The last paragraph of 011 section 9.2 said the version is changed only when no participant has unapplied changes or unresolved conflicts on `p1` and the records `p1` owns, and that the check and the change are one save operation. Write it in section 4.5 as a third check such as `checkInstanceChange`, and write in section 6's "only the plan of item 4 differs" that this check is added. In stage 1 no request that changes instances arrives (011 section 11.1), but the shape of the function is set up now.
4. **host-server's "only reads" conflicts with section 8.2.** The test participant sends operations through the HTTP API, so host-server has an operation path from stage 1. Fix sections 2.2 and 5.2 to "host-server opens the operation path from stage 1, and host-ui does not call it". Also write that the operation path must go through the same path of auth and engine (011 section 2.2), so no separate test-only bypass is made.
5. **Write down what merge compares against.** Section 4.4 wrote only "were the same records changed to different content". As in item 3 of 011 section 9.2, there are two things to compare against when applying one revision of Y: the changes that entered the common history after that revision was made, and the overlay of requester X (X's revisions not yet applied). If the latter is missing, the AI's old change overwrites the line the person fixed.
6. **Add the tool description wording to the table in section 11.** When "the scope the AI can resolve without asking" changes, both `checkResolution` and the tool description of mcp-server are fixed. If only one is fixed, what the core blocks and what the AI knows diverge.
7. **Small things.** The description "a leading letter and a number" for `RecordId` in section 3.1 should say "leading letters and a number", since the prefix can be two letters as in `mp1`. In section 8.2, the phrase "that is exactly the way" can stay since it is a design document, but "that is exactly the path" reads more easily.

## 4. Things noted separately

- **Conflicts are found only at events.** Reading is not an event, so whether the person's change and the AI's overlay collide is learned when the next event from either side arrives. With one person and one AI, the AI's next request or the person's next operation comes soon, so "it is received on the next read" in 011 section 9.4 holds. Having reads compare ahead and notify without saving is added in stage 2 if needed.
- **The first item of 011 section 9.2 item 4 (reject if a record actually written changed after the base)** does not happen under the premises of one person and one AI, merging up to the base, and serial processing. The other side's changes after the base remain in the overlay, and one's own changes are never after the base. 017 keeps this check as it is for when participants increase, and that is right.
- The two places fixed in 011 (the field-level check in section 9.4, and the plugin version of that time when restoring the past in section 8) were confirmed on 2026-11-01.
