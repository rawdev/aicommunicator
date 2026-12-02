# aicommunicator detailed design: stage 3, round trip of text results

> English translation of [the Korean original](../../ko/history/030_stage3_text_artifact_detail_design.md). The Korean file is the source.

- Written: 2026-11-07
- Author: Claude (Opus 5.5)
- Basis: [011](011_first_loop_detail_design.md) sections 4, 10, 11 and 12 (the framework), [017](017_first_loop_module_design.md) section 4.9 (the tables put in early), [029](029_core_memo_detail_design.md) (the core memo box and the work intent), [999](999_decisions.md) sections 2.1 and 4 (the two decisions of 2026-11-07).
- Scope: one loop in which scene body text is made as text from the story list, the human picks a part of the body text and says something, and the AI reads it, edits the concept screen, and makes it again. Other media such as pictures, and the second plugin, are the work of stage 5.
- Sol's review (AiAkiv evt_8f6de0f6f93e4b048d63b7a331678779) is reflected. Sol agreed with the overall flow and the five things Opus asked, and five additions before implementation were put into the matching sections (reading old selections, ids scoped to the work, the unit of text-range/1, the base for resending finish and the names at generation time, how to check whether scenes and material changed). Implementation proceeds with this.
- Sol's implementation review (AiAkiv evt_c8f6217366d94f7a908a44bb37223d1a) is reflected. Receiving plugin run errors as partial failures (section 6.2), comparing material without the source marking (section 6.5), reading again the result's "changed since then" when concepts change (section 7.3), and mapping selections at element boundaries (section 7.1) were fixed, and the `sections.content` contract decided during implementation was written in section 5.

## 1. What changed from 011

011 section 10 was written before 029. Reflecting what was decided after that changes the following.

| 011 | This document |
| --- | --- |
| `prepareGeneration` does not include memos (012 section 3.7) | Memos that touch the scope being made are included as "reference, not binding" (999 section 2.1, 2026-11-07) |
| There is no work intent | The work intent fixed at the base of the result is put at the very front of the material (029 section 11, Astra evt_f1ec section 5.2) |
| The result view is "the other side of the host screen" | It is the "Results" tab of the right panel. The panel widens when the Results tab is open (999 section 4, 2026-11-07) |
| What was in the material is not kept | The material text given to the AI is stored as it is, so each result keeps what it was made from |
| `locateInArtifact` is built | Not built. The mapping key of a text result is the scene id itself, so the core finds it directly (section 6) |
| The scope is one scene (`scope.target`) | The scope is a list of scene ids. Empty means all scenes. `targets` is added to `Scope`, and the story's `project` also accepts several |

## 2. The shape of the records

Results and selections are not concepts. They are not records of the concept screen and they do not make revisions. In history the selection id stays as the cause of an operation, and the result is stored separately and pointed to by the selection (009 section 5).

### 2.1 Tables

The tables put in early in 017 section 4.9 are used, with a few fields added.

| Table | Fields | Added fields |
| --- | --- | --- |
| generations | Generation id, common end revision, requester end revision, whether unconfirmed changes are included, scope, state | Requester, request id, digest of the material text, `sections` at generation time (key, name, order), digest of the body text received, created time |
| artifacts | Result id, medium, content digest, generation id, scope, mapping | Participant who made it, created time |
| blobs | Digest, content | None |
| selections | Selection id, participant, result, position, linked targets, the human's words, created time, whether it is the current selection | Picked text |

- Ids are sequence numbers within the work. Generations are written `gen1`, results `art1`, selections `sel1`. They are not records, so they have nothing to do with the reserved record prefixes.
- Each work has its own `gen1`, so these ids are always looked up scoped to the work. Every MCP tool takes `document`. It may be left out only when there is one work (the same rule as the current tools). The host API has the work id in the path.
- The material text and the text of results are kept in blobs by digest. The same text is stored only once.
- There are two states, `open` (being made) and `done` (the result has come in). There is no cancel. A generation left open does not change anything.

### 2.2 Result mapping

The text of a result is one text made by joining the scenes. The mapping is a list `[{ key, label, start, end }]`, where `key` is the scene id, `label` is the scene name at the time it was made (for example "Scene 2: Arrival"), and `start` and `end` are positions in the result text. The scene name comes from the `sections` received at `begin_generation`. Even if the title or order changes during or after generation, the current name is not asked again at finish.

The unit of position is the same as `text-range/1` (section 6.1). It is a half open interval `[start, end)` measured in JavaScript UTF-16 code units, in text whose line breaks are normalized to LF. This is so that the browser's selection and the core use the same unit. For example, "가😀나" has length 4 in this unit.

## 3. Making

### 3.1 begin_generation

| Input | Meaning |
| --- | --- |
| `request_id` | A new value for each request. The same value when resending after a lost response |
| `base_revision` | Base revision |
| `scope` | List of scene ids. Empty means all scenes |
| `medium` | Only `text` |

Handling is one event, like apply (011 section 9.2).

1. The resend check, the base check and merging are the same as apply. The human's changes up to the base go into the common history first. The requester's own overlay is not merged. The base used for merging is kept in requests, so a later request with an old base is rejected (the case in 011 section 13.2).
2. The base of the result is fixed as two revisions, the common end and the requester's end. If the requester's overlay is not empty, it writes "includes changes the human has not confirmed yet".
3. It calls the plugin's `prepareGeneration` (section 5). Core records are not passed. If the plugin cannot be loaded, it is rejected.
4. The core makes the material text (section 3.2). The material text is put into blobs and one row is left in generations.
5. No revision is made. If a merge happened, only the merge revision appears.

The response holds the generation id, the two base revisions of the result, whether unconfirmed changes are included, the material text, `sections`, and the base revision. The base revision is the last revision of the work at that time, and like apply it comes with the whole list of other participants' changes, notices and unresolved collisions, so it can be used as the base of the next request (011 section 11.2). Even if there are collisions, making is not blocked. It is enough for the unconfirmed change marking to be accurate.

- Steps 1 to 4 are one storage operation. Wherever it is rejected, the merge, ids, material text, the generations row and the requests record are all thrown away. The resend check comes before the base check.
- This is an exception to "there is no request without operations" of 017 section 4.5. `begin_generation` does not make a revision, but it has a stored result, the generation and the material text. The current `Engine.event` assumes the response has a revision, so the common handling is split so that it also accepts events with a different response shape.
- The core checks the `sections` returned by `prepareGeneration` before storing. Keys must not overlap, they must match the scenes in the scope one to one, and their order is kept as it is. That the keys are scene ids is written as a contract of the story plugin. The core does not guess from the prefix of the id.

### 3.2 Material text

This is the text the AI looks at when writing the body text. The order is as follows.

```text
작업 의도: 두 아이가 서로를 기다리는 이야기 (마지막으로 쓴 참여자 사람, h12)

[플러그인이 만든 범위의 개념]
인물과 장소, relation, 사실 전체, 범위의 장면 줄. read_concept 와 같은 표시 모양이다.

참고 메모(구속력 없음). 이 범위에 닿은 메모 2개, 그 밖의 메모 3개
- (memo1) [영희](n3)가 늦는 이유를 아직 못 정했다
- (memo4) 비 오는 장면이면 좋겠다

쓰는 형식
각 장면의 본문은 <<s2>> 처럼 장면 id 를 담은 한 줄로 시작한다. ...
```

(The sample above is Korean material text. In order: "Work intent: a story of two children waiting for each other (last written by participant human, h12)"; "[the concepts of the scope made by the plugin]", described as characters and places, relations, all facts, and the scene rows of the scope, in the same display form as read_concept; "Reference memos (not binding). 2 memos touching this scope, 3 other memos", with memo1 "Have not decided yet why [Younghee](n3) is late" and memo4 "It would be nice if it were a rainy scene"; and "Writing format: the body of each scene starts with one line holding the scene id, like <<s2>>. ...")

- The work intent is the one read at the base of the result. If there is none, this line is not given.
- Memos follow 999 section 2.1 (2026-11-07). Only memos that point to records in the scope and memos of stickers attached to the scope are included, and for the rest only the count is written. The records in the scope are given by `prepareGeneration`. The selection uses the same function as `read_concept` with a narrowed scope (029 section 5.1). A deleted target is written as `[철수](n1, 지워진 node)` ("[Cheolsu](n1, deleted node)").
- The core attaches the writing format. The format of a text result is the format of the medium `text`, so it does not differ by plugin (section 4).
- The material text is made from the base of the result. Even if concepts or memos change during generation, this text stays the same (010 section 9.1).

### 3.3 finish_generation

| Input | Meaning |
| --- | --- |
| `generation` | Generation id |
| `body` | Body text |

1. The generation must exist in that work, and the requester must be the participant who started that generation. Otherwise it is `TARGET_NOT_FOUND` or `PERMISSION_DENIED`.
2. The body text is read as in section 4 to make the mapping. Scene names come from the `sections` fixed in the generation. If the format is wrong, it is rejected with `INVALID_INPUT` and the generation stays open. The AI fixes it and sends again.
3. The text without the mark lines is put into blobs as the result, and one row is left in artifacts. The digest of the body text received (the original with only line breaks normalized to LF) is kept in the generation, and the state changes to `done`. Steps 2 and 3 are one storage operation, so if rejected, the open generation stored earlier stays as it is.
4. If a body text with the same original comes to a generation that is already `done`, the earlier result is returned. Sameness is judged by the original, not by the trimmed result. A body text that differs only in blank lines is also a different body text. If it is a different body text, it is `INVALID_STATE`. To make it again, start from `begin_generation`. A resend does not make a new result or notification.
5. After storage ends, the screen is told about the new result (section 7.3).

The response holds the result id, the scene mapping (keys and names), missing scenes, and a one line summary. If a scene in the scope is not in the body text, it is written as a missing scene, but it is not rejected.

## 4. Format of text results

This is the format of the medium `text`. The core reads it.

- A mark line is a line that has only `<<key>>`. Spaces before and after are ignored. The key must be one of the mapping keys of that generation (in the story, the scene ids in the scope).
- Line breaks are first normalized to LF.
- The body text starts with a mark line. If there is non space text before the first mark line, it is rejected. A body text with no mark lines at all is also rejected.
- If the same key appears twice, it is rejected. An unknown key is also rejected.
- From after a mark line up to before the next mark line is the text of that scene. Blank lines and spaces at the start and end are trimmed. A scene whose trimmed text is empty is rejected. A scene that is not going to be written does not get a mark line either (it becomes a missing scene).
- The result text is the scene texts joined with a separator (one blank line, that is, two line breaks). The `[start, end)` of the mapping covers only the scene text, and the separator belongs to no scene.
- The scene order follows the order in the body text. If it differs from the order on the concept screen, that is written in the response, but it is not rejected.

## 5. What is added to the plugin contract

| Function | Input | What it returns |
| --- | --- | --- |
| `prepareGeneration` | State, scope, medium | `{ material, sections: [{ key, label, content }], records }` or failure |
| `interpretSelection` | State, `{ text, targets }` | `{ candidates: [{ id, label, why }] }` |

- The `material` of `prepareGeneration` is the concepts of the scope written as text. Memos and stickers are not included (the core includes them). `sections` are the mapping keys and names of the result. `content` is text that writes, deterministically, the content of that key itself, and after making, the core compares this text as it is to see whether the scene changed (section 6.5). The plugin decides what goes into it. The story puts in the scene title and the ids and stored form text of the text lines. Character names are not included, so a name change is caught by the material. `records` are the ids of the records in the scope, and the core uses them to select memos. If the scope has an id that is not a scene, it fails with `TARGET_NOT_FOUND`, and if the medium is not `text`, it fails with `UNSUPPORTED_CAPABILITY`.
- `interpretSelection` offers as candidates the nodes whose names appear in the picked text. If two or more have the same name, all are offered. Candidates are only material for the AI to judge and do not change concepts.
- Neither function receives core records. They must be deterministic (the same result for the same input).
- `locateInArtifact` is not built this time. The mapping key is the scene id, so the core finds the position in the result directly from the scene, and the scene from the position in the result. It is added when a medium appears whose mapping is not decided by one key, such as pictures.

## 6. Picking and editing

### 6.1 Selection

1. The human drags over a part of the body text in the Results tab to pick it. Below the picked place appear a one line field and a "Keep as selection" button. The words may be written or left empty.
2. The host sends the selection. The position is in the `text-range/1` format, with the result id, `[start, end)` in the result text, and the picked text itself (011 section 10.2, unit in section 2.2). The host keeps the result id and range from when picking started. Even if the result list changes in the meantime, it does not attach the selection to another result.
3. The core validates the position. `start` and `end` must be integers with `0 <= start < end <= length of the result text`, and that interval of the result text must equal the picked text. Otherwise it is `INVALID_INPUT`. It does not search for the position again using the picked text to correct it. This is so that when the same sentence appears several times, it is not attached to the wrong place. Looking at the mapping, the scenes that overlap the picked interval are written as linked targets. If only the separator is picked and no scene overlaps, it is rejected.
4. That participant's previous selection stops being the "current selection", and the new selection becomes the current selection. Changing the words or range of a selection gives a new selection id. The previous selection and its words do not change.
5. If the human clears the selection, there is no current selection. The selection record remains.
6. The linked scene rows are highlighted in the concept screen (section 7.2).

A selection does not change concepts, so it is not a revision. No notification goes to the AI, so the human has to call the AI in the chat window (011 section 4).

### 6.2 read_selection

The AI reads the human's current selection. The first implementation assumes one human, so calling it without a selection id gives that human's current selection. Given a selection id, it reads that selection even if it is not the current selection. If there is no current selection it answers that there is none, but it still keeps the base revision contract below.

What it returns is the following. All are read in one storage operation and point to the same moment.

- The selection id, the result id, the two base revisions of that result, the picked text, the words the human wrote with their source (the screen) and time, and the names at generation time of the linked scenes. These are always returned. Reading does not fail even if that scene is now deleted.
- The linked scenes are split into those still alive now and those deleted. Only the alive scenes are gathered, and the current concepts narrowed to that scope are attached (the same function as the scope read of `read_concept`, and facts only once even for several scenes). For deleted scenes only the id and "deleted" are written. If all are deleted, the concept field is empty. This is not an exception that lets deleted targets be edited, but a way to keep past selections readable.
- What changed after the result was made (section 6.5).
- Candidates from `interpretSelection`. They are computed with the alive scenes and the current state.
- The base revision, the list of other participants' changes, notices, unresolved collisions. It is the same contract as `read_concept`, so it can be used as the base of the next operation (011 section 11.2).

If the plugin cannot be loaded, or running the plugin's `project`, `interpretSelection` or `prepareGeneration` fails (`INCOMPATIBLE_VERSION`, `PLUGIN_FAILURE`, `RESOURCE_LIMIT`), the read does not fail. What the core holds, such as the picked text, the words, the base and the actual deletion state of the linked scenes, is returned as it is, and only the parts of the current concepts, candidates and changes that could not be obtained are left empty. The error code is written separately in the response (`pluginError`). Why the concept field is empty is also written separately. If all the linked scenes are deleted, it is "all deleted", and if it is a plugin error, it is "could not read because of a plugin error, and the scenes are not deleted". Reading one result (`GET /artifacts/:id`) is the same. Other internal errors are not hidden.

One "current selection" line is attached at the end of `read_concept` and `read_changes`. If there is one, it has the selection id, the linked scenes, the start of the picked text and the human's words.

### 6.3 Operations with a selection as the cause

- The `selection` field of `apply_operation` is opened (it is rejected now). The selection id must belong to that work, otherwise it is `TARGET_NOT_FOUND`.
- The selection id is kept in the cause of the revision. If the selection has the human's words, the AI does not copy those words again into `human_words`. Words said only in the chat window are copied as now (011 section 10.2).
- When a revision is read with `read_history`, the selection in the cause is expanded to show the picked text, the human's words and the result id together. History keeps together "which part of which result was picked, what the human said, and how the concepts changed" (009 section 5).
- In the host's capability list (`capabilities`), `selection` is changed to true.

### 6.4 Making again

The AI calls `begin_generation` again. The new result gets a new id, and the old result and the old selections stay as they are. In the new result, the same scene is found by its mapping key (the scene id). Character positions in the old result are not used (009 section 2).

### 6.5 What changed after making

`read_selection` and the Results tab report what changed after the result was made, split into two. The two states compared are the state of that time, rebuilt from the two base revisions of the result, and the state the reading participant sees now. The state seen in the AI's `read_selection` is the AI's own state (the common history and its own changes). The state seen in the human's Results tab is the state the host screen draws, that is, with other participants' unconfirmed changes laid on top. It is the same as the state the memo box reads. Comparing with the human's own state would mark as deleted a scene the AI made that is not confirmed yet, even though it is visible on the screen (031 section 4, D1). It does not look only at the revision number of the scene row record. The text of a scene is not in the row record but in the text line records, so editing only a text line leaves the row record as it is.

- **The scene changed.** For each linked scene, if any of the content of the scene row record, the list of text lines of that scene (which text lines exist and their order), or the content of each text line differs, it changed. If it was deleted, it is "deleted". The core stores the `sections.content` received at begin, and compares it with the `content` received again for the current state (section 5).
- **The material changed.** The material text is made again from the current state with the same scope and compared. Changes outside the scene, such as node names, facts, the work intent and reference memos, are caught here, and changes of scene numbers, names and order are also caught here, because the material given to the AI became different. If a scene in the scope was deleted, it is made with only the alive scenes. For comparison, the material text without the source marking (the participant who last wrote the work intent, and the revision) is used. At begin, the digest of that text is stored in the generation too. The material text sent to the AI stays as it is, with the source marking. This is because if the intent is changed and changed back, the revision differs but the content is the same.
- If the contents of the two states are the same, it is "not changed", even if something was changed and changed back in between. The result is decided by the end state (011 section 9.3). To see the process in between, use `read_history`.

## 7. Screen

### 7.1 Results tab

- "Memo box | Results" tabs are put at the top of the right panel of the host screen. When the Results tab is open, the panel widens (about 40% of the screen in a wide window). In a narrow window it moves down as now.
- If there are several results, one is picked from the list at the top. The newest comes first.
- Above the result are shown the participant who made it, the base revision of the result, the names of the scenes in the scope, the "includes changes the human has not confirmed yet" mark, and what changed since then (section 6.5) (011 section 4).
- The body text is split by scene, and each scene has its name at generation time as a header. A missing scene is written as "This scene is not in the body text".
- Each scene's text is drawn as one text block per scene, and the block carries the `start` of the mapping. The scene name header, the missing scene notice and the space between scenes are not included in position computation. When mapping a screen selection to `[start, end)` of the result text, each of the two ends of the selection is compared in document order with each scene text block, to see whether it is before, inside or after it. If it is inside a block, the length of the text from the start of the block to the boundary (in UTF-16 code units) is added to that block's `start`. If it is outside the blocks, the start is clipped to the beginning of the first scene text after it, and the end to the end of the last scene text before it. Boundaries inside text and boundaries between child elements (as when a whole scene block is picked) are handled the same way. If the drag included a header or notice, only the part inside scene text remains. If the pick spans two scenes, it becomes an interval that includes the separator between them.
- Above the result is shown "Drag over the body text to leave words on that part. Click a scene to highlight its row in the story screen." In the end of stage 3 experiment it was hard to tell how to pick (031 section 4).
- If there is no result, "Ask the AI to make a result and it will appear here" is shown. There is no "Make" button for the human to click. The AI writes the text.

### 7.2 Scene highlight

- When one scene of the body text is clicked or text inside it is picked, the host sends `{ event: 'focus', targets: [scene id] }` to the plugin screen. This is a new message from the host to the plugin screen (deferred to stage 3 in 029 section 7.1).
- The story screen highlights that scene row and scrolls it into view. If the id is unknown, it does nothing. If the scene is deleted, there is nothing to highlight.
- The highlight is screen state. It is not stored.

### 7.3 Notifications

- Now, when storage ends, one revision id is sent with Server-Sent Events. Results and selections are not revisions, so notifications with a kind are added: `event: artifact` and `event: selection`. A notification without a kind is a revision, as now.
- The current host.js does not look at the `event` line and treats all `data` as revisions. It is fixed to read by kind.
- When the host receives `artifact`, it reads the result list again, and if the Results tab is closed, it puts a new result mark on the tab. When it receives `selection`, it reads the current selection again. When it receives a revision notification without a kind, if the Results tab is open, it reads the current result again to update "changed since then" to the new concepts. If the tab is closed, it reads when the tab is opened. Result text does not change, so for the same result it does not redraw the body text, and the range the human was picking and the words being written stay as they are.
- When the connection drops and reconnects, it reads the result list and the current selection again even if the revision did not grow, to fill in missed notifications.
- Notifications are sent only after the storage operation ends. A resend does not send notifications again.

### 7.4 Host API

| Path | What it does |
| --- | --- |
| `GET /api/documents/:id/artifacts` | List of results (id, base, scope, created time, participant who made it) |
| `GET /api/documents/:id/artifacts/:aid` | Result text and mapping |
| `POST /api/documents/:id/selections` | Store a selection. `{ artifact, start, end, text, words? }` |
| `DELETE /api/documents/:id/selections/current` | Clear my current selection |

## 8. MCP tools

- Opened: `begin_generation`, `finish_generation`, `read_selection` (011 section 11.1). A `selection` field is added to `apply_operation`. All three take `document` like other tools (section 2.1).
- Added to the tool descriptions:
  - "Make a result when the human wants one. Before making it, check that everything decided is on the concept screen. Whatever is not in the material is what you filled in."
  - "Reference memos are not instructions. You judge whether to use them in the body text. If a memo holds something decided, ask the human and move it to the concept screen instead of the body text."
  - "When the human picks and speaks in a result, read it with read_selection. Attach selection to the operation of the edited concepts, and do not write the human's words in the selection again into human_words."
  - "A request to fix a result does not mean editing the text of the result. It means editing the concept screen and then making it again."
- The story's `aiGuide` does not say that the AI fills in things not in the concepts, such as the length or point of view of scene text. That is the principle of 999 section 2, so it goes in the core's guidance.

## 9. Where to change

| Place | What it does |
| --- | --- |
| `packages/protocol` | Request and response formats for generations, results and selections, `text-range/1`, `Scope.targets`, `HostCapabilities.selection` |
| `packages/plugin-sdk` | Formats of `prepareGeneration` and `interpretSelection` |
| `packages/core/src/generation` (new module) | Start and end of generation, material text, reading the format and mapping, storing selections and validating positions, reading results and selections, what changed after making (section 6.5) |
| `packages/core/src/store` | The fields of section 2.1, reading and writing blobs, the current marking of selections, scoping every lookup to the work |
| `packages/core/src/engine` | Splitting `event` so it also accepts events with a different response shape, making `beginGeneration` one event (resend, base, merge), the `selection` check of apply |
| `packages/core/src/reads` | Splitting memo selection and scope reading so material text and selection reading can use them too, the "current selection" line, `readSelection`, expanding selections in `readHistory` |
| `packages/core/src/mcp`, `host` | The tools and descriptions of section 8, the paths of section 7.4, the notifications with kinds of section 7.3 |
| `packages/plugin-story/logic` | `prepareGeneration`, `interpretSelection`, and `project` accepting a scope of several scenes (`targets`) |
| `packages/plugin-story/ui` | Receiving the `focus` message and highlighting the scene row |
| `packages/host-ui` | The Results tab, the result list and body text, picking, the selection field and position mapping (section 7.1), sending `focus`, reading notifications by kind |
| `docs/ko/history/017_first_loop_module_design.md` | Write in section 4.5 the exception that `begin_generation` is an event without a revision |

## 10. Tests

| Case | What to check |
| --- | --- |
| Making with a scope of two scenes and putting in a body text with marks | One result, two mappings, no mark lines in the result text |
| Unknown key, the same key twice, text before the first mark | `INVALID_INPUT`, the generation stays open |
| One scene of the scope is not in the body text | The result is made and the missing scene is in the response |
| Making while the AI has an overlay | The unconfirmed change marking, and the state of that time is rebuilt exactly from two base revisions |
| The common state changes after the result was made | The state at the time of making comes out as it was from the two base revisions (011 section 13.2) |
| An old base request after `begin_generation` put the human's deletion into the common history | Rejected because the base went backward, even though there was no concept change of one's own (011 section 13.2) |
| Resending `begin_generation` with the same request id | The same generation id and response |
| Memos that touch the scope and memos that do not | Only touching memos are in the material text as "reference", and for the rest only the count |
| Making after writing the work intent, and editing the intent during generation | The stored material text has the intent at the time of making |
| Another participant calls `finish_generation` | `PERMISSION_DENIED` |
| The same body text and a different body text for a `done` generation | The same result, `INVALID_STATE` |
| A body text that differs only in blank lines, a body text with the same text under a different scene key | Both are different body texts, so `INVALID_STATE`. A resend does not make a new result or notification |
| A body text without mark lines, a scene that becomes empty when trimmed | `INVALID_INPUT` |
| Changing the scene title and order after begin, then finish | The names and order of the mapping are those at begin |
| Two works each with `gen1`, and the same participant finishing them in turn | Each work finishes only its own generation, and results and selections are not mixed |
| A work whose plugin cannot be loaded | `begin_generation` is rejected, the memo box still opens. `read_selection` returns the picked text and words and does not say the scene was deleted |
| `project`, `interpretSelection` or `prepareGeneration` fails while running or goes over a limit | `read_selection` and reading a result return the original, the words, the base and the actual deletion state, and write the error code separately |
| Picking across two scenes | The linked targets are two scenes |
| Picked text differs from the position, a non integer position, out of range, picking only the separator | `INVALID_INPUT` |
| Picking around emoji, Korean with combining characters, several lines, the boundary between two scenes | The positions of the core and the screen are the same (UTF-16 units) |
| Picking scene s2 and then deleting s2, deleting only one of two scenes, deleting all, bringing back with restore | The picked text, the words and the names at generation time are always readable, and only the current state marking differs |
| Editing the words of a selection | A new selection id, the previous selection and words unchanged, the current selection is the new one |
| An operation with a selection id attached | The selection id is in the revision cause, and `read_history` expands the picked text and words |
| An operation with a selection id that does not exist | `TARGET_NOT_FOUND` |
| Words written in a selection, then corrected in the conversation | The original on the screen does not override the later instruction. Both remain (011 section 13.2) |
| Candidates of `read_selection` | Nodes whose names appear in the picked text are candidates, and if two have the same name, both |
| Leaving the scene row as it is and editing, adding or deleting text lines | The scene changed |
| Changing a node name, a fact, the work intent, or a memo touching the scope | The scene unchanged, the material changed |
| Changing and changing back, changing the work intent and then restoring it, or writing it again with the same text | Not changed. The material text sent keeps its source marking |
| Reading while the human has changes not yet in the common history | Compared with the state the human sees |
| The human reads a result while the AI's changes are not confirmed | A scene visible on the screen is not marked as deleted. The AI's `read_selection` looks at the AI's own state |
| Making again | A new result id, the old result and selections unchanged, the same scene is found by key |
| Determinism | `prepareGeneration` and `interpretSelection` give the same result for the same input |
| Browser: Results tab | A new result appears through a notification, and clicking a scene highlights its row in the story screen |
| Browser: picking | Dragging to pick and writing words to keep, then `read_selection` returns the same text and words |
| Browser: editing concepts and changing them back with the Results tab open and closed | The body text and the range being picked stay the same, and only "changed since then" follows the new state |
| Browser: picking a whole scene block, before and after the body text, child boundaries of the body area, boundaries inside the headers before and after | Mapped to body text positions without the scene names. Picking only a header gives no selection |
| MCP end to end | Making, picking, an operation with a selection, and making again run through the tools |

## 11. When stage 3 counts as done

As in 011 section 13, the tests of section 10 pass, and the experiment of 009 section 6 is run, changed to a story. The experiment uses a real AI session, so whether and how to do it is asked of rawdev after implementation is finished.

## 12. What is not decided

- A feature for the human to edit the text of a result directly. As in 999 section 2, the principle is to edit the concept screen, not the result, so it is not included this time.
- Deleting results and cleaning up old results. Decided together with the intermediate storage rule of 999 section 3.2.
- When several humans make selections. Decided together with the case of three or more participants.
- Mapping for other media such as pictures, and `locateInArtifact`. Decided in stage 5.
