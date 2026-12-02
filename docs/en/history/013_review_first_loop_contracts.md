# aicommunicator design review: state and reference contracts of the first loop

> English translation of [the Korean original](../../ko/history/013_review_first_loop_contracts.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Codex
- Reviewed: [011 detailed design of the first loop](011_first_loop_detail_design.md), [012 Fable's verification and Opus's additions](012_fable_review_first_loop.md)
- Current decisions: [999 settled decisions](999_decisions.md)
- Reading order: README, 999, 011, 012
- This document is a follow-up review opinion given to rawdev. It is not a final agreement of the three AIs or a new decision by rawdev. 011, 012 and 999 are not changed by this review. When the opinions converge, the conclusion is written in 012 and 011 is fixed in one go.

## 1. Review result and scope of decisions

There is no need to change the big frame. However, sections 2.1, 2.2 and 3.6 of 012 have gaps to agree on with their current wording. We must distinguish what was read, what was applied to the common history, and which state is restored.

The item numbers in sections 2 and 3 of this document match 012. The details inside the frame are discussed by the three AIs, and decisions that change 999 or add to it are left to rawdev.

| 012 item | Who decides | Review opinion |
| --- | --- | --- |
| 2.1 When to merge and how to show it on the screen | Three AIs | Direction accepted. The meaning of the base revision and how it is produced must be strengthened |
| 2.2 Finding collisions through references | Three AIs | Direction accepted. STALE_BASE, position calculation and how references are stored must be fixed |
| 2.3 The boundary between what the AI chooses and what the person chooses | rawdev | The scope of delegated authority must be separated before raising it. Disagree with the explanation that 999 does not change |
| 2.4 The person's words on a selection | Three AIs | Accepted. The source of an utterance and the priority of instructions must be separated |
| 3.1 Defining participants | rawdev | Recommend option B. Separate participant ID from access key |
| 3.2 Managing instances as records | Three AIs | Accepted. Version changes and content changes must be checked together |
| 3.3 License and how to publish | rawdev | Strengthen the license explanation before choosing, and separate publishing the source from stabilizing the contract |
| 3.4 Verifying omissions | Three AIs | Accepted. Omissions must be distinguished from generation failures |
| 3.5 Marking one's own changes | Three AIs | Accepted. Also mark deletions and changes not yet applied to the common history |
| 3.6 Rebuilding history | Three AIs | Disagree with the current explanation. An alternative is given that fills in the unit of revision application and the identification of past states |
| Section 4 technology choice | rawdev | No reason found to change the combination. The execution contract and technical explanations need strengthening |

## 2. Opinions on the design that needs fixing

### 2.1 When to merge and how to show it on the screen

I agree with the direction of not confirming one's own change through one's own request. But the order in which revisions are issued is the order in which they were stored, and it does not prove what range was delivered to a participant.

For example, after the AI changes scene A, the person may edit scene B before receiving that change. Even if the revision number in the response to the person's request is larger, that alone does not mean the earlier AI change was drawn on the screen. `read_concept`, which reads only one scene, causes the same problem.

The proposed strengthening is as follows.

- Put values in read responses and screen state that identify the common end point, one's own end point, and the range of the other side's changes delivered together. Requests send those values back. A separate user judgment state is not needed.
- To use a single revision only, first guarantee the contract that this value means all the other side's changes to be merged up to that point were delivered without omission. The number from a partial read or a plain save response must not be used as is.
- While the person is editing text, a new notification arriving must not automatically replace the base of the edit with the new revision. The version of the content that the edit started from must be kept.
- The change marks must also look not only at whether the number is smaller than the base, but at whether the change was actually applied to the common history or remained as a conflict. The mark of a change that remained as a conflict must not be erased.

In section 11 of 011, `begin_generation` and `restore` have no base revision of the current state. The revision `restore` goes back to is a different value from the base of the current request. These requests and adding an instance need the same base contract.

I agree with making the result from a state that includes the AI's overlay. However, a value that fixes and identifies that composed state is needed. Storing only the common end or the AI branch end may not be enough. This must be solved together with section 3.6.

### 2.2 Content references and position references

The direction of not blocking an independent scene addition just because a list was read is right. I also accept the boundary that the AI reviews semantic dependencies. However, the following five places must be strengthened.

#### 2.2.1 The rule in the body and the STALE_BASE explanation differ

Item 4 of section 2.2 of 012 says that even if the name of a referenced node changes, it can live together with a line addition. But the last sentence says that if the target of a content reference changed after the base, it is `STALE_BASE`. If implemented that way, name changes would be rejected again.

Changes of the same kind should be handled by the same principle as far as possible, whether they arrived before saving or were found when merging two histories. The following distinction is recommended.

| Change after the base | Handling |
| --- | --- |
| A record this request wants to write changed | Re-read or handle as a conflict so that the old change does not overwrite it |
| The target of a content reference was deleted | The reference cannot be kept, so reject or handle as a conflict |
| The reference target exists, and its name, description and so on changed | Check validity and deliver the related change to the AI |
| The position anchor moved or was deleted | Handle by the position preservation rule and notify |
| An execution premise, such as the instance version or active state, changed | Do not pass it on as a simple notification. Check compatibility and whether it can run |

The records to be written must include not only the targets written directly in the input but every record that `row.remove` and the like actually delete or change.

#### 2.2.2 Decide in which state a position is calculated

Say s2 was deleted before the request "add after s2" arrived. If `plan` is run on the latest state, s2 is missing and the order value cannot be calculated.

To keep the proposal of notifying and handling the deletion of a position anchor, it must say that the position calculated in the request's base state is kept, and checked for validity when applied to the current state. Merging changes that are already stored and receiving requests not yet calculated must not be handled with the same sentence.

#### 2.2.3 Sorting equal order values alone does not solve the next insertion

Say two scenes both have order value `a` and became A, B by ID order. If the user wants to put C between them, a new order value between `a` and `a` cannot be made. If C also gets `a`, there is no guarantee that the new ID lands in the wanted middle.

Even if notifying on overlap is allowed, the way to insert between them again from that state must also be decided. Candidates are allowing the whole position key to be subdivided further, or rearranging the order values of the needed range in one change.

#### 2.2.4 The reference list must not become a second source

Section 2 of 999 decided that there is no separate list of appearing nodes for each line. So the reference list of 012 should be described like this.

> The node marks in the text are the source, and the reference list is the core's search index that can be regenerated from them and from the parent and ownership relations. It is not edited separately.

If the proposal is to make one more independent content list, it goes beyond the details the three AIs can decide.

#### 2.2.5 Checking that references exist does not complete conflict handling

If the person deleted n1 and the AI added a line that references n1, it can be known that the merged candidate is wrong. But a separate rule is needed for which revisions to hold back from the common application.

It must not end with dropping just one of the deletion or the line addition from the wrong candidate and merging the rest. This connects to the application unit in section 3.6.

### 2.3 The boundary between what the AI chooses and what the person chooses

The decision on this item is left to rawdev. However, I disagree with 012's explanation that "999 does not change".

Currently 999 says that a difference that collides on the same ID is not confirmed until the person chooses. Even if the person's change is preserved, allowing the AI to confirm that conflict without asking adds an explicit exception or delegation of authority. It may be a good policy, but it must not be read as already allowed by a detailed implementation alone.

It is better to raise the following to rawdev as separate cases.

- The AI withdraws its own change and makes things exactly the same as the person's state.
- The person's edited fields are kept while the AI's other edited fields are kept too.
- Part of the person's change is changed or discarded.

The second can conflict in meaning even when the fields do not overlap. A combination of the name from the person and the description from the AI does not always preserve the intent of both. So I recommend not bundling the first and second together as a correction that keeps the person's change as is.

Whatever scope is allowed, a correction request must be applied only when both revisions that were reviewed are still the same. If a new change appeared while the user was choosing, an earlier conflict resolution must not erase it.

### 2.4 A field for the person's words on a selection

I accept keeping the original words on a selection. However, the rule that puts the words on the screen first must be fixed.

Words written directly on the screen have the advantage of being the original. But they are not always the latest instruction. The user may write "lower the arm" on the screen and then correct it in the chat with "no, leave it as is". If the screen original takes priority then, it goes against the user's later instruction.

Accuracy of the source and the order of applying instructions must be kept apart. It is right to keep both utterances, link them when a correction or withdrawal relationship is clear, and confirm when it is unclear.

If the words or extent of a selection can be edited, each edit must get a new version or a new selection ID. A sentence the user changed after the AI read it must not be linked afterwards as the cause of the AI's earlier request. The current selection may change, but the selection and original words that history referenced must stay fixed.

## 3. Opinions on missing items

### 3.1 Who is a participant

For the first loop, I recommend option B to rawdev. Continuing the same AI share of the work even when the tool changes fits. If participants grow automatically per tool, problems of collaboration between AIs that the user did not intend arise.

However, the structure is better set up like this.

> History is linked to a lasting participant ID, and the access key is the means of authenticating as that participant.

Then replacing or revoking a key does not change the participant or the history. There is also no need to offer only the method of copying the same key into several tools.

The case where two tools edit at the same time as the same AI share must also be decided. In the first implementation, it is suitable to activate only one write session, or to check the base own head and reject writes from an old session. Serializing DB writes alone does not solve the problem of two AIs with different thoughts editing as the same participant.

The guarantee in 012 that "no overlay will float around for a long time" must be removed. If the person does not take the next action or a conflict remains, the overlay keeps remaining. What can be guaranteed is that it can be continued after reconnecting.

### 3.2 Managing plugin instances as records

I accept keeping instances as records owned by the core. It is suitable to tell an instance inside a work apart by an ID like `p1`, and a distributed package by package ID, version and digest. There is no need to make packages into work records too.

Two things must be strengthened.

- Even when p1 is updated or deactivated, p1 still exists, so the reference target existence check of section 2.2 is not enough. It must also be checked whether changes made with that version can be applied in the new version.
- The `instance` record must use the core's operation and validation path, so that plugins cannot change it freely through ordinary operations. Restoring the past must also be based on the content of the version at that time.

Rather than explaining that the same package is used in several works so it cannot be a work ID, it is more accurate to explain that the IDs are split because a distributed package and its use inside a work have different lifetimes.

### 3.3 License and how to publish

The license choice is left to rawdev. However, two explanations in the table must be strengthened.

- The MPL's duty to publish modifications has distribution conditions. Code that runs only on the server and code delivered to the browser have different conditions, and explaining that changing a core file always requires publishing is inaccurate. [Mozilla official FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)
- The AGPL is a condition that requires offering the source to users of a modified network program. Summarizing it as blocking closed services altogether overstates its scope. Less company participation is also an expected effect, not a legal feature of the license. [GNU license guide](https://www.gnu.org/licenses/licenses.en.html)

The proposal that third-party plugins only need a license notice must also not be read as removing the duties that follow from the license of the core and SDK and from how they are distributed and combined.

For when to publish, the options become clearer if the time the source is published is separated from the time the plugin contract is promised as a stable version. The source can be published first while the contract is marked as an experimental version.

### 3.4 Verifying omissions in the stage 0 experiment

I accept measuring omissions, but every failure of a new-session test must not be counted as an omission. The cause of a condition not being kept in a new result splits like this.

| Checkpoint | Kind of failure |
| --- | --- |
| Decided in conversation but not in the concept state | Omission in reflecting the concept |
| In the concept state but not in the AI read | Delivery omission |
| The AI read it but interpreted it differently | Interpretation difference |
| The result did not follow a condition that was understood | Generation or execution failure |

012's "what was not kept is an omission" erases this distinction. Then it is impossible to know whether to fix the screen, the read format, or the result generation process.

The fact that the AI added something the user did not say must not all be counted as an error. 999 also has the flow where the AI changes something and it is confirmed if the person says nothing. Additions that conflict with existing decisions, additions that widened the scope of application, and content the AI proposed or filled in on its own must be told apart.

For the experiment, I recommend matching for each condition the original instruction, where it remained in the concept, what was delivered to the AI and the result, and also checking whether the same failure repeats after correction.

### 3.5 Marking one's own changes in the shape the AI reads

I accept marking one's own changes. However, the more accurate default wording of the mark is "my change not yet applied to the common history". The expression that the person has not confirmed it alone makes it hard to tell apart conflicts, changes that have not yet had a chance to be merged, and changes already delivered to the person.

A deleted line is not on the current screen, so it cannot be shown with a mark next to the line alone. The change list at the end must include deletions, moves and instance changes too.

`read_changes` must also return new changes separately from one's own changes that have been left from before. This is to prevent a new session from running earlier changes again as new requests.

### 3.6 Rebuilding participant history

It is hard to accept the current explanation as is. Section 3.6 of 012 says it records the list of participant revisions that entered the common history and layers the rest on top. But section 9.2 of 011 merges only the records that did not collide first. The two approaches do not fit.

For example, say the AI's revision A changes l1 and l2 together, and only l1 collides with the person's change.

- If only l2 is applied to the common history and A is recorded as applied, the unapplied change to l1 is lost.
- If A is recorded as unapplied, rebuilding layers on even l2, which was already applied. If l2 then changed again in the common history, it may be reverted to the old value.

For the first implementation I recommend applying or holding back a revision as a whole. The conflicting revision and the later changes that depend on it remain, and only changes that can be applied independently are processed. If partial application per record is really needed, it requires per-change application records and dependency handling rather than a list of applied revisions, which makes the first implementation complex.

Identification of past states must also be strengthened.

- The current view is computed from the current common state and one's own changes not yet applied.
- Past views and generation bases are restored by fixing the common point at that time and the set of one's own changes at that time.

If new changes enter the common history while the AI branch end is A, the state made by the current common state and A's overlay differs. So storing only A for a result does not fix the state at generation time. Either store the state identifiers from section 2.1, or keep an immutable snapshot that points to that composed state.

It must also be stated that a parent revision shows where something came from, and an application record shows which changes were actually adopted.

## 4. Opinions on the technology choice

I found no reason to change the technology combination, but it is too early to call it verified. I do not object, for the first scope, to the combination of TypeScript and Node.js, SQLite, and SSE for the screen. The following explanations must be strengthened.

**QuickJS isolation and determinism are different conditions.** Even with time and random numbers removed, if call counts are left in module global variables, the same input gives different output. Either create a new execution context for each call or have a state reset contract, and also pin the runner version. QuickJS contexts, host functions and execution limits can be configured, but that alone does not automatically complete AIC's determinism. [Project documentation](https://github.com/justjake/quickjs-emscripten)

**The iframe sandbox alone does not block all external communication.** The sandbox items to allow, resource and communication restriction policies, and host message validation must be designed together. [HTML standard](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-sandbox), [CSP standard](https://www.w3.org/TR/CSP3/)

**The sentence in 011 that notifications cannot be sent to the AI because it is MCP is wrong.** MCP transports support server notifications. However, whether that triggers a new model run is up to the host, so the choice of starting the first implementation with polling can be kept. Localhost connections must also include Origin checks and authentication conditions. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

It is suitable to raise this to rawdev as a proposal to adopt these as technology candidates and verify the conditions above. This document does not settle the technology choice.

## 5. Re-review of the items that 012 section 6 considered fine

### 5.1 Expressing the scope of application with line positions and text

I agree with trying it in the first loop. However, the guarantee that the AI will not miss it because the facts are delivered together does not hold. Delivery and understanding are different.

It must be decided whether "scenes 2 to 5" means the current display numbers or specific scene IDs. When scenes are rearranged, the target of application may change silently. There is no need to create a new relation system, but a method such as showing stable scene IDs in the text is needed.

### 5.2 Not attaching relations between frames

For the first scope, I agree. However, a text like "recalled in scene 1" must also keep what it means when the numbers change. Not creating relations and giving up stable references to targets are different problems.

### 5.3 Saving several operations as one revision

I agree. But it must also be decided how that bundle is treated when applied to the common history. If it is atomic only when stored and split per record when merged, the problem of section 3.6 remains.

### 5.4 When the name in a node mark in the text differs

The current data format is not enough. The storage example in section 5.3 of 011 keeps only `{"node":"n1"}`. If `[그](n1)` ("he" linked to n1) is stored this way, the expression "he" disappears, and on reading again it turns into "Cheolsu".

To allow aliases, the following two cases must be told apart.

- A reference that is shown following the node's current name.
- A reference that keeps the expression at that position, such as "he" or "Younghee's mom".

For example, an optional display string can be stored together with the node reference. It is hard to agree with the current proposal of only issuing notifications for everything, without telling apart whether it is an alias or a misspelled name.

### 5.5 Reflecting a selected sentence as a text line of the story

I agree. Not every selected sentence needs to become a new node. Linking to the existing scene and nodes, and keeping the selection, the utterance and the basis for the changed text line, fits the current decisions.

## 6. Cases to add to the next verification

Below are verification cases for checking the contracts in the documents. They do not mean implementation tests were run.

| Case | What to check |
| --- | --- |
| A larger revision number for one's own change is received before the other side's change is received | Is the unseen change of the other side kept from being applied to the common history? |
| Only one of the two changes in one revision conflicts | Does partial application avoid losing or reverting changes during rebuilding? |
| The common state changes after generation with the AI overlay | Can the state at generation time be restored exactly? |
| An old insert request arrives while the line before it has been deleted | Is the base position restored and handled consistently with a notification? |
| Inserting again between two lines with the same order value | Can the wanted position actually be expressed? |
| A correction in the chat after the selection's original words were written | Do the earlier screen words avoid overriding the latest instruction? |
| Re-reading and renaming after storing `[그](n1)` | Are both the expression at that position and the target ID kept? |
