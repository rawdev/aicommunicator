# aicommunicator detailed design: sharing and importing results

> English translation of [the Korean original](../../ko/history/033_shared_artifacts_detail_design.md). The Korean file is the source.

- Written: 2026-11-08
- Author: Claude (Opus 5.5)
- Basis: rawdev's concept change "AI and AIC share the results of each plugin" (2026-11-08). The concept was put together by Fable from the discussion with rawdev and Astra's review, and sent to the AiCommunicator session (AK evt_a0f906830fcf42d4ab6cbbf818618dd1 principle discussion, evt_59c205a2fd7d459ab60af386e7e52ab4 novel plugin design and four rawdev decisions, evt_f7ea0a4cc46843459f0a50966b7250ba Astra's review). Sections 9 and 10 of the [novel plugin design](../plugins/novel.md) (Fable, before commit), [999](999_decisions.md) section 2, [030](030_stage3_text_artifact_detail_design.md), [032](032_common_protocol_detail_design.md).
- Scope: only the AIC main body (the division of work in 032 section 1). The records, operations and screen of the novel plugin are the plugin side's share, and this document decides the general core features it will use.
- Status: rawdev confirmed the main line of the concept. How to change the sentences of 999 and a few confirmations still need rawdev's decision (section 8).
- Review reflected (2026-11-09): Sol's design review is reflected (section 10).

## 1. What changes

999 section 2 said "What is shared is on the concept screen. ... What is not on the concept screen is what the AI filled in when making the result", and so it was read as saying that results are not shared. rawdev's conclusion on 2026-11-08 is "results are also shared by the human, the AI and AIC".

- **What stays the same.** The concept screen is the center. What was decided is in records. Results are not concepts (030 section 2). Results do not change and do not make revisions. AIC does not know the meaning of results.
- **What changes.** The reading "results are not concepts, so they are not shared" is dropped. Results are not concepts, but they are shared. The AI may read results and do the next work on that basis. A result decided as the base for continuing can be imported by that plugin as its own records.
- **"Shared" does not mean "becomes a concept".** Only what is imported becomes a concept. Whether this distinction matches rawdev's meaning needs to be confirmed (section 8, item 2).

## 2. What a result is

Every plugin instance has its own content. The content of a concept plugin is records inside AIC, and the content of an external connection is the representation in the outside tool (common protocol draft section 4.1, 999 section 3.1).

"A plugin's result" is not a new kind. It is exactly the generated result of 030, text the AI made from material produced by `prepareGeneration` from the concepts of that instance. "Each plugin's result" means a result made from the concepts of that plugin. In an external connection instance, what was sent (the bundle and the run record), observations and reports sit in the same position (032 section 5).

**Results that are not text (rawdev, 2026-11-08).** Results are not only text. Results that are not text, such as pictures and sounds, are also shared, and the premise is that the AI can read and interpret them. How AIC stores results that are not text and passes them to the AI and plugins is decided later (section 9). The core features of this document (section 4) are built with the current text results, but their shape is kept from being tied only to text.

| | record | Result |
| --- | --- | --- |
| What | What the human and the AI decided | What the AI made by filling in from the concepts |
| Who makes it | Operations of the human and the AI | Generation by the AI (for external connections, the outside tool) |
| Does it change | It changes through operations and stays in history. It is merged and collides | It does not change. Making it again gives a new id |
| Where it is | Records of the plugin instance (stored by the core) | The core's `artifacts` and `blobs`, belonging to a generation record |
| Is it shared | Yes | Yes (this change) |
| Is it a concept | Yes | No. If imported, the imported content becomes records |

## 3. Three layers of sharing

| Layer | Meaning | Now | What changes |
| --- | --- | --- | --- |
| Reading | The AI reads results and does the next work on that basis | `read_selection` (030). `read_artifact` is designed in 032 section 9 but does not exist yet | The sentences of the AI guide (section 5). The tools stay the same |
| Keeping | AIC stores results and lets the human and the AI find the same thing again | `artifacts` of 030, the Results tab | None |
| Importing | A plugin imports a result decided as the base for continuing as its own records | None | The core features of section 4 |

- What the AI filled in on its own in a result is not decided. What is decided is still in records. Working on the basis of a result does not mean taking the result as fact. To take the content of a result as decided, it is moved to the concept screen or imported.
- Nobody edits a result. To change it, the concepts are edited and it is made again, or it is imported and then the records are edited.
- Reading works regardless of the editing instance. Importing is an operation that writes concept records, so it works only when that plugin instance is the editing instance (the rule of 032 section 3.3 as it is).
- The general external connection (`aic.link`) has no records of its own, so it does not import. If a dedicated plugin appears that edits what came back as its own content, it is an ordinary concept plugin and uses the same import method.

## 4. What is added to the core

Three general features for importing. The novel plugin uses them first, but other plugins use the same method, like a picture plugin that imports a picture as a character's appearance.

### 4.1 Passing a result to an operation

Plugin logic is inside an isolated engine and cannot read the core's store. So the core reads the result and passes it to the plugin.

- **Request.** `artifact?: { id: string; keys?: string[] }` is added to `OperationRequest`. It is a request level field, the same way as `selection` of 030. `keys` is the range to pass (scene ids in the story), and if left out, all sections of the result. An empty list and repeated keys are `INVALID_INPUT`.
- **Check order.** It follows the current request handling order of the engine.
  1. Outside the storage operation, the shape of the request is checked. The shape of the id and `keys` of `artifact`, and whether it was sent together with `resolves` or `take` (sent together, it is `INVALID_INPUT`).
  2. Inside the storage operation, the same request id is looked up first. `artifact` is included in the hash of the request arguments. If it is a request that already succeeded, the stored response is returned as it is, and the checks below, the version raise (section 4.3) and a new plan are not done. If `artifact` or `keys` differ for the same request id, it is `REQUEST_ID_REUSED` as now.
  3. A new request goes through the current base check, the editing instance check (032 section 3.3) and the write version check (section 4.3).
  4. Within the same storage operation, the result is looked up. If it does not belong to that work, it is `TARGET_NOT_FOUND`. If `keys` has a key not in the result's mapping, it is `INVALID_INPUT`. A missing scene (missing in 030) has no section, so it cannot be put in `keys`.
  5. The value to pass is made and fixed, and the plugin is called. If it fails before the plugin is called, the current atomicity that throws away the whole storage operation, including the merge, is kept as it is. No number, record or version raise is left.
- **What is passed.** `{ id, unconfirmed, sections: [{ key, label, text }] }` is put into `CallContext.artifact`. `sections` follows the order of the stored mapping, not the order of `keys` in the request, and holds only the sections narrowed by `keys`. `unconfirmed` is whether that result was made including unconfirmed changes (030). The result does not go into the input of the plugin operation. The plugin reads only `CallContext.artifact`. `sections[].text` is the shape of a text result. When handling results that are not text (section 9), a kind field is added to sections and it is widened so that it can hold a reference to preserved material instead of text. `text` is not promised as a permanent required field for all kinds.
- **Splitting into sections happens in one place.** The stored shape of a result is one text, the mapping `[{ key, label, start, end }]`, and missing scenes (030). The text of a section is obtained by applying `start` and `end` to the stored text as JavaScript string positions. This conversion is one function in the core, shared by `CallContext.artifact` and the screen read of section 4.2. This is so that the two places do not interpret order or positions differently.
- **The cause is the fact of passing.** In the cause of the revision that the request made, `cause.artifact = { id, keys }` is kept. This is the fact "this range of this result was passed to this request", not that the whole range was imported. This is because it is not an error if the plugin uses only part of it or none at all. `keys` is written sorted in mapping order, and if it was left out when sent, all keys passed are written. The text of the result is not put into the cause. Results do not change, so they can be read again by id at any time.
- **Read text.** `read_changes` writes this revision as a fact that can be checked, like "operated with s2, s3 of result a3 passed". What was actually imported and how is said by the plugin's change summary. If the result was made including unconfirmed changes, "a result containing unconfirmed changes" is written too. This is because the imported text may contain changes of the human or the AI that are not merged yet. For the core to guarantee even the range actually imported, a separate contract where `plan` returns the range it wrote, and a check of it, are needed. They are not built now (section 9).
- **Deleted scenes.** `keys` is checked only against the result's mapping, and whether that scene exists in the current records is not checked. So for now, the section of a deleted scene can also be passed to the plugin. What to skip and what to reject is decided by the plugin. When there is nothing to import, between the plugin rejecting in `plan` (an error) and returning a result with no change, the core expects a rejection. If it rejects, the storage operation of that request, including its merge, is thrown away, and no empty revision with only a cause is left.
- **The plugin decides whether it is an import.** Which operation uses a result, and how it turns it into records, is decided by the plugin's `plan`. The plugin's `describe` can put `usesArtifact: true` on an operation that uses a result. The AI sees this mark and attaches `artifact` to that operation. This mark is only guidance and not proof that it was actually used.
- **When used together with a selection.** In this scope, `selection` stays only as the cause of the operation (what the human looked at and said). Even now, selections are not passed to the plugin's `plan`. So when `selection` and `artifact` are sent together, the plugin receives the whole sections of `keys`, not the selected part. Even if only one paragraph of a scene was picked, the whole section of that scene is passed. The selection and the result may be different results (the case of comparing two results). Importing only the selected part needs the selection information to be put into `CallContext` and rules for its relation to the result and for cutting it out, so it is decided later (section 9).
- **SDK.** `artifact?` is added to `CallContext` of `plugin-sdk`, and `usesArtifact?` to operation descriptions. The call format and documents of the screen side SDK, and the input schema of MCP's `apply_operation`, are changed together.
- **Size.** The current limits of the isolated engine (`Limits`) are only time, memory and return size, and there is no input size check. So a limit is put on the total UTF-8 bytes of the section text passed (`maxArtifactBytes`, default 1MB; named `maxHandedTextBytes` since 2026-12-15, because it is not a limit on saved outputs or on data between screens, 999 section 3.4). Going over is `RESOURCE_LIMIT` before the plugin is called, and the AI narrows the range with `keys`. A single section can go over the limit by itself, so it is not promised that splitting will work. In that case the response says that the section is over the limit.

The novel plugin design (novel.md sections 4 and 9) wrote that the core looks at `artifact` in the operation input. This document changes it to a request level field. This is because the core must know the range to keep it in the cause, and the core does not rely on the input shape of plugin operations. The plugin side is adjusted to read `CallContext.artifact` (section 8, item 3).

### 4.2 Reading results from the plugin screen

For a human to import from the screen, the plugin screen must read the result list and text.

- `readArtifacts` is added to the host connection (`METHODS` of host.js). Without arguments, it returns the list of results of that work (the list the Results tab of 030 receives: id, generation, base, `unconfirmed`, scenes of the scope, name of the participant who made it, created time, plus "which concept instance it was made from", which appeared in stage B). Given `{ artifact }`, it returns the sections `{ key, label, text }` of one result split by the same conversion as section 4.1 (in mapping order), and the missing scenes.
- The host uses the current `GET /api/documents/:id/artifacts` and `GET /api/documents/:id/artifacts/:artifact` as they are. The current response for reading one has the text and a mapping with `start` and `end`, so splitting into sections goes through the conversion of section 4.1 (sections are added to the server response, or the same function is put in a shared package). There is no new server API.
- The host decides the id of the work currently shown and calls it. The plugin screen reads only that work's results, and giving the result id of another work is `TARGET_NOT_FOUND`. Results made from another instance in the same work can be read. This fits the meaning of sharing.
- It only reads. Reading results makes neither a revision nor a version raise.
- Importing is sent by the screen as an ordinary operation request. The current `METHODS.applyOperation` of the screen builds the request by picking only fixed fields, so it is changed to check the `artifact` field and pass it on as it is. The screen's requests also go through the checks of section 4.1 and the editing instance check.

### 4.3 Opening work with a different package version

When a plugin is fixed and its package version raised, old work cannot be opened now because the version differs from that of the instance record (`INCOMPATIBLE_VERSION` in `pluginOf` of engine.ts). In the novel plugin decisions, rawdev decided "with the same `dataVersion`, old work opens" (passed on by Fable, 2026-11-08).

The `version` of the instance record is "the lowest version of code that can handle the content of this work". It is not a content change by the user but a control value of the core, so it is handled differently from concept operations.

| Common instance record and the core's package | Read | Write |
| --- | --- | --- |
| Same package version and `dataVersion` | Yes | Yes |
| Same `dataVersion`, the core's package version is higher | Yes | Yes. The version is raised before writing (below) |
| Same `dataVersion`, the core's package version is lower | Limited read (below) | `INCOMPATIBLE_VERSION`. Old code is not allowed to edit work written with a new version |
| Different `dataVersion` | `INCOMPATIBLE_VERSION` as now | The same. `migrate` (011) is built when `dataVersion` changes |

- **The version is raised directly in the common history.** In the storage operation where higher code first writes to that instance, after step 2 of the check order of section 4.1 (looking up the same request) and before planning, one revision put directly into the common history is made. Its kind is `instance` (the same method as adding an instance in 032 section 3.2), and what changes is only the `version` and `digest` of that instance record. The cause says `{ upgrade: { package, from, to } }`. After that, the requester's operation piles up in the participant history as usual. The two are one storage operation, so if the operation fails and the storage operation is thrown away, the version raise revision disappears with it and the next write raises it again.
- **There are no version changes in participant histories.** Only revisions put directly into the common history change instance records, and revisions of concept operations do not change instance records. So version changes are not subject to merging and do not become collisions. Even if two participants write with their own new code at different times, the storage operation that wrote first raises the common history, and the next storage operation sees the common history already raised.
- **Never lowered.** The version is only raised. Code lower than the common value does not raise it, and its writes are rejected. Merging and resolving collisions (`take`, withdrawal) handle only participant revisions, so they cannot withdraw or undo a version revision. `restore` skips instance records as now, so it does not lower the version.
- **The check uses the common value.** `pluginOf` looks at the common instance record as now. If the common history has already been raised, writes from lower code are rejected. A method that keeps a mark only on the participant side is not used. With it, lower code could keep writing by looking at the old common value (Sol confirmed this with the current code).
- **Resending the same request.** If a successful request is sent again, the stored response is returned first, and neither the version check nor the raise is done.
- **Raising the version is outside the plugin run time limit (2026-11-27).** In the remote PostgreSQL store rawdev-aic, when an AI participant with revisions of several hundred records not yet in the common history first wrote to an aic.mindmap 0.2.4 instance with a 0.2.5 core, it was rejected with `RESOURCE_LIMIT` ("요청 하나의 플러그인 실행 시간을 넘었다", "exceeded the plugin run time of one request"). The version raise happened when `planSteps` first called the plugin, so its time counted toward `REQUEST_BUDGET_MS` (10 seconds), and the version raise rebuilt the overlay for each participant and sent an INSERT for each row, which went over 10 seconds on the remote DB. The storage operation was thrown away and the version raise disappeared too, so sending again gave the same result. So `planSteps` was changed to load, with `write`, the plugin of the instance used by plugin operations before it starts timing, following "before planning" of this section as it is (a request with only core operations does not load it, as in 029 section 4.1). Changing the limit to add only the time of `runner.call` was also possible, but the way that matches the order of this section also needs fewer fixes. Because of this, a request where an earlier core operation fails and loading the plugin of a later plugin operation also fails now gives the plugin side error (such as `INCOMPATIBLE_VERSION`) first. In the check order of section 4.1 the write version check comes before planning, so this is right. Along with this, `replaceOverlay` inserts several rows in one statement (128 rows at a time, and the rest split into row counts that are powers of 2, so there are only eight kinds of statement text).
- **`checkInstanceChange` (011 section 9.2)** stays as the condition for a version change where `dataVersion` changes and the content must be moved. It is not used for version raises with the same `dataVersion`. That condition rejects when there are unmerged changes, but with the same `dataVersion` the content is not moved, so there is no reason for that.
- **Limited read.** Even with the same `dataVersion`, old code does not know record kinds that new code added. The paragraph records of the novel plugin are an example, and Sol confirmed that giving such records to the 0.1.0 story plugin silently leaves out only the body text without an error. So when reading with lower code, `incomplete: "older_plugin"` and the text "This work was written with aic.story 0.2.0, and the core now has 0.1.0, so the content may not all be shown" are attached to the response of concept reads (`read_concept`, the screen's concept read, the concept part of `read_selection`). Lower code does not do generation (`begin_generation`) (`INCOMPATIBLE_VERSION`). This is because a result would be made with content missing from the material. Reading memos, results and history has nothing to do with the plugin, so it works as it is. A way for a plugin to guarantee that old code reads all of the new data is decided when it becomes necessary.
- Versions are compared with semver. `read_changes` writes a version revision like "aic.story from 0.1.0 to 0.2.0".
- **External connection instances.** `aic.link` does not make concept revisions when sending and updating, so there is no "first writing revision". So the same check is done in storage operation A of 032 section 4.3 (where the run record is kept as `requested`) and in the storage operation that records observations, and if the core's `aic.link` is higher, the common instance record is raised first in the same way. If it is lower, sending, updating and observing are rejected, and stored records can be read. This version is the version of the `aic.link` package, separate from the vendor and the chosen protocol version (032 section 11). A retry with the same AI request id looks at the stored record first, following the rules of 032 section 4.4, so outside runs do not overlap.

### 4.4 What was decided while implementing sections 4.1 and 4.2

These were decided on 2026-11-09 while building the passing and the screen read. They are looked at together in the implementation review.

- **The function that splits into sections is one, `artifactSections` of `@aic/protocol`.** The engine's `CallContext.artifact` and the server's read of one result share it. `sections` and `instance` were added to the response of reading one result (`GET /api/documents/:id/artifacts/:artifact`), and host.js returns them. There is no new server API.
- **Shape check.** If `artifact` has fields other than `id` and `keys`, it is `INVALID_INPUT` (in the core, the screen and the MCP input alike). This is because writing `keys` wrongly as `key` would silently pass all sections. Attaching `artifact` to a request with only core operations is also `INVALID_INPUT`, because there is nowhere to pass it. For the id it only checks that it is non empty text without spaces, and an id of another work goes as far as the lookup and becomes `TARGET_NOT_FOUND`.
- **The request hash is the request as it is.** The same keys written in a different order, and leaving out `keys` versus writing all keys, are different requests, so with the same request id they are `REQUEST_ID_REUSED`.
- **The write version check comes right before looking up the result.** Higher code makes the version revision then, and if the result check fails, it disappears with the storage operation. Lower code gets `INCOMPATIBLE_VERSION` before the result is looked at (032 section 3.6, "after merging, before planning").
- **Rejection reasons.** A scene not in the body text is `artifact_key_missing`, and a key not in the mapping is `artifact_key_unknown`, and if both apply, the former is reported. For size, going over in total is `artifact_too_large` ("narrow the range with keys and send in parts"), and going over with a single section is `artifact_section_too_large` ("this section cannot be passed even when split with keys"), and `details` holds `{ limit, total, sections: [{ key, bytes }] }`. The limit is not the isolated engine's `Limits` but `Engine.maxArtifactBytes` (1,048,576 bytes; `Engine.maxHandedTextBytes` since 2026-12-15).
- **The value to pass is made once per request and fixed.** The same value goes to every plugin operation of that request, and it does not go to `initialize`.
- **Read text.** "operated with s2, s3 of result a3 passed" is attached to the new change line of `read_changes`. Whether the result is unconfirmed is not stored in the cause, and is looked up at read time from that result's generation record. `read_history` returns the cause as it is, so `cause.artifact` is visible.
- **The screen's `readArtifacts`.** The list is `{ ok: true, artifacts }`, and one is `{ ok: true, id, generation, instance, basis, unconfirmed, createdBy, createdAt, sections, missing }`. The whole text and mapping, changed since then, the current selection and the scope scenes of the list (`scenes`) are not included. The public type `ArtifactSectionsRead` has the same fields (Sol's 033 implementation review F2). Core rejections are not thrown but returned as `{ ok: false, error, summary }` so that the screen sees the code. The screen's `applyOperation` only looks at the shape of `artifact` (an object, two fields, a text and a list of texts) and passes it on, and empty `keys`, repetition and whether it is that work's result are checked by the core with the same checks as for the AI.
- **MCP.** There is no new tool. The AI gets the result id and keys from the `finish_generation` response and from `read_selection`. "What is not on the concept screen is not shared" in the first paragraph of GUIDE did not match 999 section 2, so it was changed to "The human, you and AIC see results together, but the place where things stay as decided is the concept screen. What is not on the concept screen is not decided yet" (the changed decision of 999 section 7.1).
- **Test plugin.** `note.import` (`usesArtifact: true`) was added to the note package. It makes notes from the sections received and keeps their source (result id, key, name, unconfirmed), and rejects in plan if nothing was passed or there is no section to move.

## 5. What does not change and what only needs wording changes

- **Result storage of 030.** The tables and storage stay the same. "Results and selections are not concepts" of 030 section 2 is still right. The 030 document has no sentence saying "results are not taken as a premise", so there is no text to fix.
- **032.** Bundles, external connections, record tables, moving and the editing instance rule do not change. Importing is a plugin operation of `apply_operation`, so it falls under "only operations that write concept records require the editing instance" of 032 section 3.3 as it is. An `artifact` field is added to the `apply_operation` line of 032 section 9 (section 4.1). The instance version rules of 032 section 11 (including `aic.link`) follow section 4.3.
- **MCP tools.** There is no new tool. An `artifact` field is added to `apply_operation`.
- **AI guide (GUIDE in mcp.ts).** "If the human asks to fix a result, do not edit the text of the result but edit the concept screen and make it again" in the description of `finish_generation` stays as it is. This is because results are not edited. One sentence is added here: "If you and the human decided to use a result as the base for continuing, and that plugin announces an operation that uses results (`usesArtifact`), attach `artifact` to `apply_operation` to import it. A result before importing is not decided. For imported records too, their role (body text, reference material, alternative) is said by the plugin's read." As Sol pointed out, importing as records does not make every sentence of the body text a confirmed fact of the story world. "Whatever is not in the material is what you filled in" in the generation guidance is about generation, so it is still right. The description of the `artifact` field of `apply_operation` says "`keys` are the section keys produced by `prepareGeneration` of the plugin that made that result (scene ids in the story)". This is so that the AI does not get lost about keys in other plugins too (Fable's suggestion).

## 6. Tests

| Situation | Test |
| --- | --- |
| Passing a result | In an operation with `artifact` attached, the test plugin receives the sections of `CallContext.artifact` in the stored mapping order, narrowed by `keys`. Regardless of the order of `keys` in the request |
| Splitting into sections | `CallContext.artifact` and the screen's `readArtifacts` give the same section text from the same result. Positions are right even in text mixing Korean and emoji |
| A result of another work | `TARGET_NOT_FOUND`, nothing is written |
| Wrong keys | `INVALID_INPUT` if `keys` is empty, has repeated keys, or has a key not in the mapping or a missing scene |
| State after an error | For the rejections above, size overflow, and forbidden field combinations, no merge, number, new record or version revision is left |
| Resending | Sending the same request again gives one revision and the same response. Changing `artifact` or `keys` with the same request id gives `REQUEST_ID_REUSED`. A retry of a failed request is checked again, unlike a resend of a success |
| Cause and read text | `cause.artifact` keeps the id and the keys sorted in mapping order. `read_changes` writes "operated with ... passed". It is not an error if the plugin uses only part or none, and the read text does not say "imported". If the result contains unconfirmed changes, that mark appears |
| Together with a selection | Even if `selection` is one paragraph, the plugin receives the whole sections of `keys`. A result different from the selection's may be passed. Both stay in the cause |
| Editing instance | If the importing plugin is not the editing instance, `not_editing_instance` (after stage B of 032) |
| Together with a collision request | Sent together with `resolves` or `take`, it is `INVALID_INPUT` |
| Size | Going over the limit gives `RESOURCE_LIMIT` before the plugin is called. A single section going over is also rejected with its guidance |
| Screen read | The list and single read of `readArtifacts`, rejecting the id of another work, reading results of another instance in the same work. Reading makes neither a revision nor a version revision |
| Importing from the screen | The screen's `applyOperation` checks the `artifact` field and passes it, and it goes through the same checks |
| Version raise | When a 0.2.0 core first writes to work made with 0.1.0, one version revision appears in the common history first and the operation follows. If the operation fails, the version revision does not remain either. Version changes are not in participant histories and do not become collisions |
| Versions at different times | A version raised once more (0.2.0 to 0.3.0) while unmerged changes remain, merging after two participants each wrote, rejecting lower code that connects again and tries to write. The version is never lowered |
| Merging, resolving collisions, restore | After `take`, withdrawal or `restore`, the version and digest of the instance record are not lowered. Concept content is handled by each rule |
| Read by lower code | `incomplete: "older_plugin"` and the guidance text are attached to concept reads, and it does not claim to be normal while silently leaving out new records. Generation is rejected. Reading memos and results works |
| Version of external connections | In storage operation A of the first send of `aic.link`, a version revision appears, and lower code rejects sending, updating and observing. Outside runs do not overlap on a retry of the same request |
| Results do not change | Even if the records are edited after importing, the text and digest of the result stay the same |

The test plugin is kept in `tests/fixtures/` as a small concept package that moves results into records. For the version tests, two copies of the same package that differ only in version are kept. We do not wait for the novel plugin.

## 7. Build order

This is its relation to the order of 032 section 14.

- This concept does not block stage B of 032 (instances and moving). Moving and the editing instance are independent of importing.
- **The version raise of section 4.3 is built together in stage B.** This is because the path that handles the `instance` revision put directly into the common history and the instance record is the same as adding an instance in stage B. Building it separately would fix the same place twice (Sol's recommendation).
- **The passing of section 4.1 and the screen read of section 4.2 come after stage B.** This is because the editing instance check for importing appears in stage B.
- Sections 4.1 and 4.2 come before stage C of 032 (external connections) (rawdev decision, section 8 item 4). In the order of 032 section 14, it is B, then the passing and screen read of 033, then C. The version check of `aic.link` (end of section 4.3) is built in stage C.

## 8. What rawdev decided and what is left to decide

On 2026-11-09, all four were decided as recommended.

1. **The two sentences of 999 section 2.** "AIC has the AI look at the concept screen, not the result, while talking with it through text or tools" and "What is not on the concept screen is what the AI filled in when making the result" conflict with today's conclusion. **They are changed to the sentences Fable and Astra proposed (rawdev decision).** "Results are shared by the human, the AI and AIC. The AI reads results and does the next work on that basis, and AIC keeps results so that the same thing can be found again. A result decided as the base for continuing is imported by the plugin as its own records, and history keeps which range of which result was imported. AIC does not know the meaning of results, and the meaning is said by the plugin's read and the AI guide." This was written in 999 sections 2 and 7.1 (2026-11-09).
2. **The distinction between "shared" and "concept" (rawdev decision, the reading of this document is right).** Sharing a result does not mean the result becomes a concept. Results remain shared material that does not change, and what is decided is in records. Only what a plugin imported becomes a concept.
3. **Where the field that passes a result goes (rawdev decision, a request level field).** Instead of "`artifact` in the operation input" of novel.md, it is a request level `artifact` field and `CallContext.artifact` (section 4.1). The novel plugin side adjusts to this.
4. **Implementation timing (rawdev decision, right after B).** Section 4.3 (version raise) is put into stage B together, and sections 4.1 (passing) and 4.2 (screen read) are done right after stage B of 032 and before stage C (external connections) (section 7). This is because the novel plugin can use body text import early, and both jobs use the editing instance check of stage B as it is.

## 9. What is not decided

- How to handle results that are not text. The premise that the AI can read and interpret them is decided (section 2). How AIC stores them (blob, external link), how the AI reads them (picture or sound content in MCP), and in what shape they are passed to the plugin's `CallContext.artifact` (a material reference) are decided later. The format of bundles that are not text in 032 section 16 is decided together at that time. So `sections[].text` of section 4.1 is the shape of text results, and other kinds are widened by adding other fields to the same `sections`.
- Other plugins importing the representation or reports of an external connection. For now the AI reads the report and edits with ordinary operations of a concept plugin (032 section 7). A way to import the representation directly is decided when it becomes necessary.
- Deleting or hiding results. For now results only pile up.
- The core guaranteeing the range actually imported. For now the cause is the range passed (section 4.1). If needed, a contract is added where `plan` returns the keys and targets it wrote and the core checks them.
- Importing only the selected part. The selection information must be put into `CallContext`, and the relation to the result, the cutting rules, and the exact range to keep in history must be decided (section 4.1).
- A way for a plugin to guarantee that old code reads all of the new data (the condition for lifting the limited read of section 4.3).

## 10. Review reflected

2026-11-09. Sol's design review of 033 ([review033_sol.md](../../../records/reviews/review033_sol.md), counterexamples [review033_checks.mts](../../../records/reviews/review033_checks.mts), AK evt_7d575dfd90f24e8c9287ba97019cd82f). Sol agreed with the direction of splitting reading, keeping and importing, and did not turn the undecided items of section 8 into decisions.

| Point | Where it was reflected |
| --- | --- |
| F1 [P1] Where the version raise is stored and that it only increases, and the paths of merging, withdrawal and `aic.link` | Section 4.3. The version is raised with an `instance` revision put directly into the common history and is not kept in participant histories. It is not lowered, and the check uses the common value. `checkInstanceChange` only when `dataVersion` changes. `aic.link` uses the same method in storage operation A. Section 7 puts the version raise into stage B together |
| F2 [P2] Even with the same `dataVersion`, a read by lower code can leave things out | Section 4.3 "limited read". The `incomplete: "older_plugin"` mark, rejecting generation by lower code |
| F3 [P2] Writing the range passed as the range imported | Section 4.1 "the cause is the fact of passing", read text "operated with ... passed". Guaranteeing the range actually imported is in section 9 |
| F4 [P2] The selected part does not go to the plugin | Section 4.1 "when used together with a selection". The selection stays only as the cause and the whole sections are passed. Partial import is in section 9 |
| Check order, request hash, `REQUEST_ID_REUSED`, atomicity, sorting `keys` | Section 4.1 "check order", "request" |
| Conversion that splits into sections in one place, passing through the screen's `applyOperation` | Section 4.1 "splitting into sections happens in one place", section 4.2 |
| Not promising `sections[].text` as a required field for all kinds | Section 4.1 "what is passed", section 9 |
| No input size limit in the engine | Section 4.1 "size" (`maxArtifactBytes`, now `maxHandedTextBytes`) |
| The role of imported records is said by the plugin | AI guide in section 5 |
| Boundaries of the tests | The table of section 6 |

