# Novel plugin: a concept screen with facts, scenes and body text

> English translation of [the Korean original](../../ko/plugins/novel.md). The Korean file is the source.

- Written: 2026-11-08
- Direction: rawdev. Written up by: Fable
- Review order: Fable's design (this document) → rawdev's decisions (section 14) → Opus's detailed design and implementation → Sol's review
- Based on: [007 concept screen](../history/007_concept_screen.md) section 4.1, [011 first loop](../history/011_first_loop_detail_design.md) sections 5 and 6, [029 core memo](../history/029_core_memo_detail_design.md), [030 text artifact round trip](../history/030_stage3_text_artifact_detail_design.md), [032 common protocol detailed design](../history/032_common_protocol_detail_design.md), [033 sharing and adopting artifacts](../history/033_shared_artifacts_detail_design.md), [999 decision record](../history/999_decisions.md)
- Fix (2026-11-09): aligned with rawdev's decisions (four on 2026-11-08, four on 2026-11-09) and the core contract of 033. An artifact is passed not as operation input but in the per-request field `artifact: { id, keys }`, and the plugin reads `CallContext.artifact` (sections 4 and 9). Version handling follows 033 section 4.3 (section 10). The sentence in 999 section 2 was confirmed on 2026-11-09 (sections 2 and 14).
- Fix (2026-11-09, fifth): added the time ordering of facts and the ordering of scenes as section 16 (0.3.0). Absolute time, world lines and calendars, scene metadata, the view in the order things happened, and the band of empty time. What rawdev decided is in section 16.9.
- Fix (2026-11-09, fourth): took the seven choices the implementation session made while building the screen as they were, and wrote them in sections 7.1, 7.2, 7.3 and 7.5 (the expand rules, "+ paragraph" on a scene row, the adopt button and list, and the confirmation step of adopting everything).
- Fix (2026-11-09, third): decided the six questions the implementation session asked while building the logic. Paragraph marks only in memos and in what the AI says (sections 3 and 8), skipping scenes with empty text (section 4), removing leading and trailing spaces of paragraphs (section 4), the node scope of narrowed reads (section 6), no extra line for scenes without body text in a full read (section 6), and the content of scenes without body text being the same as in 0.1.0 (section 5.2).
- Fix (2026-11-09, second): applied Opus's answers to four checks in sections 4, 7.3, 8 and 12, and wrote in section 7.6 the work that came over to the story screen side from the stage B implementation of 032. rawdev decided that once the design is done, Opus does the implementation (sections 13 and 14).
- This document is a design proposal. What rawdev decided and what remains open are in section 14. The parts that rely on the core follow the contract of 033, and this document describes how the novel plugin uses it.

## 1. What this is

The current story plugin (`aic.story`) is a list of facts and scenes. The body text is an artifact of 030, so the core holds it and the host's artifact tab shows it. The novel plugin adds **body text** to this and holds three things as its own content: facts, scenes and body text (rawdev 2026-11-08).

- Facts and scenes stay as they are now. Neither the shape of the records nor the operations change.
- Body text is a list of paragraphs for each scene. An artifact made by the AI is brought in when someone decides "let's go with this", or the person and the AI write and edit paragraphs directly. Body text that has been brought in is a "decided thing" on the concept screen. It stays in history, and changes by the person and the AI are merged.
- The plan plugin that handles plans is built separately. It is not put into the novel plugin (rawdev 2026-11-08). References between the two will use the "reads between plugins" of stage 5 once that is decided, as in 999 section 3.1 (section 11).

Every plugin instance holds its own content, and the AI reads that content with the plugin's reads and changes it with the plugin's operations. The content of a concept plugin is records inside AIC, and the content of an outside connection is a representation in the outside tool. The novel plugin is an ordinary concept plugin among these. There is nothing special about it.

## 2. Relation between body text and artifacts

On 2026-11-09, 999 section 2 was decided as: "Artifacts are shared by the person, the AI and AIC. The AI reads artifacts and does the next work based on them, and AIC keeps artifacts so the same one can be found again. An artifact chosen as the basis to continue from is adopted by the plugin into its own records, and which range of which artifact was adopted is kept in history" (033 section 8). Sharing an artifact does not mean the artifact becomes a concept. The artifact stays as shared material that does not change, and only what the plugin adopted becomes a concept (rawdev 2026-11-09). The 030 rule "an artifact is not a concept" stays as it is. In a novel, the body text is the work itself, so the person must polish the sentences directly, and the polishing must stay in history. So the two are split like this.

| | Artifact (030) | Body text (this plugin) |
| --- | --- | --- |
| What it is | Text the AI made by generation. Material shared by the person, the AI and AIC, and a proposal | Text the person and the AI decided on. Content of the concept screen |
| Where it is | The core's artifacts and blobs. Not a record and not a concept | The plugin's `para` records |
| Who changes it | Nobody changes it. Making it again gives a new id | The person on the screen, the AI through operations. Revisions are made |
| Screen | The host's artifact tab | Under the scene on the novel screen |

What links the two is **adopting** (`body.adopt`). It puts the per-scene text of an artifact into the body paragraphs of that scene. Adopting is a decision, "we decided on this text", so it is an operation and makes a revision. After adopting, the artifact stays as it is. The core records in the cause of the revision which scenes of which artifact were passed, and this plugin's change summary says how many paragraphs were actually adopted into which scene (033 section 4.1).

When a scene that has body text is made again, the new artifact is a "rewritten proposal". The body text does not change. It changes only when the person looks and adopts again. Long text goes through artifacts like this, and one or two sentences can be fixed by the AI directly with `para.update` (the guidance in section 8).

999 section 2, "parts the user touched while looking at an artifact can also be treated as nodes", still holds. Text picked in the artifact tab is a selection of 030, and if there is body text, `interpretSelection` offers the paragraph that holds that text as a candidate (section 5.4).

## 3. Shape of the records

| Kind | Prefix | Content | Note |
| --- | --- | --- | --- |
| node | n | name, kind, note | Unchanged |
| relation | r | a, b, name | Unchanged |
| row | f, s | list (fact or scene), order, title | Unchanged |
| line | l | parent (row), order, text (Segment list) | Unchanged. A short line saying "what happens" in a scene |
| sticker | st | memo, target, basis, pos | target can also be a para |
| **para** | **b** | scene (id of a row), order, text (Segment list) | Newly added. One body paragraph |

- Each paragraph is a record. Only at paragraph level does editing one paragraph stay in history as a change to that paragraph, and the person and the AI do not collide when they edit different paragraphs. If a whole scene were one text, two people editing different sentences would still be changing the same record.
- Order is an order value from `orderBetween`, as for line. Paragraphs have an order only inside a scene. When a scene is moved, its body text goes with it.
- The text is a Segment list, as for line. The mark `[철수](n1)` can be used but is not required. Marks inside the text of lines and paragraphs point only to nodes, facts and scenes, as now. The mark that points to a paragraph, `[문단](b3)`, is used in memo text and when the AI speaks to the person. Putting it in the text of a line or a paragraph gives `INVALID_INPUT`, as now. There is no reason to point to another paragraph inside a novel sentence, and a paragraph has no name to follow when changed (2026-11-09). Paragraphs adopted from an artifact come in as plain text without marks, and the AI or the person adds marks where needed. When a name changes, only the marked places follow, the same as for line.
- The prefix `b` must not clash with the core's reserved prefixes. This was checked (2026-11-09): the prefixes the core uses are `memo`, `intent`, `p` for instances, `gen`, `art`, `sel`, `c` for collisions, `h` for revisions, `sw` for move proposals, and `x` when there is no prefix. It also does not clash with the plugin's `n`, `r`, `f`, `s`, `l` and `st`.
- Which artifact the body text came from is not written in the record. The artifact id stays in the revision of the adopt operation, so it is known from history.

There is no separate mark to tell scenes with body text from scenes without. If there is a para that points to the scene, it has body text.

## 4. Operations

Operations on facts, scenes, nodes, relations and stickers stay as they are now. The following are added.

| Operation | Input | What it does |
| --- | --- | --- |
| `para.add` | scene (scene id or $name), after (id of the paragraph before; null for the very front, left out for the very end), text | Adds a paragraph |
| `para.update` | para, text | Edits the text of a paragraph |
| `para.remove` | para | Removes a paragraph |
| `para.move` | para, after | Changes the order within the same scene. To move to another scene, remove and add |
| `body.adopt` | mode (`replace` or `append`, default replace). The artifact and the scene range are not operation input. They come in the `artifact: { id, keys }` field of the request (below) | Adopts the per-scene text of the artifact passed in the request as the paragraphs of those scenes. In `describe`, this operation has `usesArtifact: true` |

The summaries of paragraph operations are as follows (decided after a hands-on test on 2026-11-09). `para.add` and `para.remove` write the first 40 characters of the paragraph. `para.update` does not just cut the front part. It trims the identical text at the start and end of the text before and after the edit, and writes only the changed place and its surroundings (12 characters before and after, up to 80 in total), like "b3: from "...밤이었다. 눈이 쌓였다..." to "...밤이었다. 눈이 녹았다..."" (from "...it was night. Snow piled up..." to "...it was night. Snow melted..."). If only the front were cut, `read_changes` and the change record would not show what changed when the change is near the end. If the text before and after is the same, it is not refused, as with `line.update`, and a revision is made with the summary "b1: 바뀐 것 없음" (no change). If the visible text is the same and only marks inside the text changed (a `[철수](n1)` mark added to a name), it is "b1: 글 속 표시만 바뀜 \"first 40 characters...\"" (only marks in the text changed). The AI sees the text of unconfirmed changes only through summaries (item 8 of section 14 below), so the summary must say where the change is.

The rules of `body.adopt` are as follows.

- Plugin logic cannot read the core's artifacts. An artifact is passed in the `artifact: { id, keys? }` field of the `apply_operation` request (033 section 4.1, rawdev 2026-11-09). `keys` are scene ids, and if left out, all scenes of the artifact. The core puts the sections of that artifact, in the stored mapping order, into `CallContext.artifact = { id, unconfirmed, sections: [{ key, label, text }] }`. The artifact does not go into the operation input. The core refuses before calling the plugin: `TARGET_NOT_FOUND` if the artifact does not belong to this work, `INVALID_INPUT` if `keys` is empty, repeats a key, or names a scene that is not in the mapping or is missing, and `RESOURCE_LIMIT` if the total text passed is over 1MB. In that case the AI narrows the range with `keys`.
- If it is `body.adopt` and there is no `CallContext.artifact`, the plugin refuses with `INVALID_INPUT` (`artifact_required`). When the person adopts on the screen, the request has the same shape (section 7.3).
- Every single line break in the text is taken as a paragraph boundary. Empty lines and lines with only spaces are dropped, and for lines with text, the text with leading and trailing spaces removed is the paragraph text. Indentation is a shape the screen draws, not text, and if trailing spaces stayed, the same sentence would become different text (2026-11-09). Dialogue in novels is often split line by line without empty lines, so if only empty lines were boundaries, several sentences would become one paragraph. It is deterministic, so adopting the same artifact twice gives the same paragraphs.
- `replace` removes all current paragraphs of that scene and puts in the new paragraphs. `append` adds them after the last paragraph. Both are a revision with one change.
- Scenes not in the artifact and missing scenes are refused by the core in the `keys` check, so they do not reach the plugin. Among the sections passed, scenes that have now been removed (keys that are in the mapping but have no row with `list: "scene"`) and scenes where the artifact text is empty so no paragraph comes out are skipped and written in the summary. It does not `replace` with empty text and remove the current paragraphs. Emptying the body text is the job of `para.remove`, not of adopting (2026-11-09). If all the passed scenes were removed or empty and there is nothing to adopt, the plan refuses with `INVALID_INPUT` without changes. The core also expects a refusal. When it is refused, the save work including the merge is dropped, so no empty revision with only a cause is left (033 section 4.1, Opus 2026-11-09).
- Even if a selection (`selection`) is sent along, the plugin receives the whole scene sections of `keys`. Adopting only one picked paragraph is not in this design (033 section 9, to be decided later).
- Marks are not added automatically to incoming text. Marking nodes with short names ("강", "그", which are also everyday words meaning "river" and "he") by matching characters would tie the wrong places together.
- The summary says what was actually adopted, because what the core records in the cause is only the fact that it passed something: "operated with s2 and s3 of artifact a3 passed" (033 section 4.1). For each scene it writes the number of paragraphs and the method, like "adopted from artifact a3: scene 2 (7 paragraphs, replaced), scene 3 (4 paragraphs, appended). Scene 5 was removed and skipped". The mark "artifact containing unconfirmed changes" is not put in the plugin summary. The core writes it only once, on the "operated with ... passed" line of `read_changes` (033 section 4.1; Opus passed on that rawdev decided this, 2026-11-09). So the plugin does not need to read `CallContext.artifact.unconfirmed`.

When a scene is removed with `row.remove`, the paragraphs of that scene are removed too. It is the same as the current rule that removes text lines along with it. When a node or scene is removed, marks inside paragraphs become plain text, also the same as for line.

Added to the check (`validate`): the scene of a para must be a row with `list: "scene"` (`para_not_in_scene`). Broken references and notices about differences between mark text and names follow the same rules as for line.

Added to references (`extractRefs`): the scene of a para is a hard reference `parent`, and marks inside the text are `node_mark` and `row_mark`. A sticker that points to a para is a soft reference, as now.

## 5. Generation and body text

### 5.1 Material

The current body text of the scenes in range is put into the material text of `prepareGeneration`. A scene with body text gets the heading "decided body text", and all its paragraphs are written. For the AI this is not material but a decided thing, and the guidance in section 8 says it must be left as it is unless the person asked for a rewrite. Memos are put in by the core, as now.

### 5.2 What changed after making

The paragraph list is put into `sections[].content` in addition to the scene title and text lines. The "scene changed" of 030 section 6.5 then also catches changes to body text. If the person edited one sentence of the body text after the artifact was made, the artifact tab and `read_selection` report it as "scene 2 changed". The core does not change. The content just gets longer. For a scene without body text, the content is kept as the same text as in 0.1.0 (by leaving out the body field). This is so that old artifacts do not show as "scene changed" even after the version goes up (2026-11-09).

### 5.3 Making again

Exactly as in 030 section 6.4. A new artifact gets a new id, and the body text does not change. When the person looks at the new artifact and decides to adopt it, it changes then with `replace`. Pressing a scene in the artifact tab highlights that scene and its body text on the novel screen (section 7.5), so the person compares the two side by side.

### 5.4 Selection

`interpretSelection` offers as candidates, as now, the nodes whose names appear in the picked text, and on top of that the paragraphs that hold the picked text. These are paragraphs of the linked scene whose text (without marks) contains the picked text exactly. If there are several, all are offered. The reason is "the picked text is in this paragraph". For body text adopted from an artifact not long ago, it is found almost always. If an old artifact is picked after the body text was edited a lot, it may not be found. In that case, having no candidate is correct.

## 6. Reading

The text of `project` gets the body text attached for each scene.

```
장면
1. (s1) 제목 "기다림" l1: [서울역](n2) 앞에서 기다리는 [철수](n1)
                        l2: 눈이 온다
   본문 b1: 서울역 앞은 눈이었다. ...
        b2: 철수는 ...
2. (s2) l3: [영희](n3)가 도착한다
   본문 (없음)
```

- When reading with a narrowed range (`scope.targets`), all body text of those scenes is written, and "본문 (없음)" (body text: none) is written for scenes without body text (the example above). The nodes appearing in those scenes include not only nodes marked in text lines but also nodes marked inside paragraphs, and stickers attached to paragraphs are also in range (2026-11-09).
- When reading everything, only scenes with body text get the number of paragraphs and the first sentence of the first paragraph: "본문 7개 문단. 첫 문단: 서울역 앞은 눈이었다." (Body text, 7 paragraphs. First paragraph: It was snowing in front of Seoul Station.) No line is added for scenes without body text, because a full read of a work with no body text at all must be the same as in 0.1.0 (2026-11-09). As a novel gets longer, a full read would fill up with body text, and the AI would have a hard time seeing the skeleton of facts and scenes. When body text is needed, the AI reads again with a narrowed range. This is written in the guidance.
- `scenes[].body: [{ id, text, display }]` is added to the JSON. The screen uses it. Even in a full read, the JSON includes everything, because the screen must receive it all at once. Only the text is shortened.
- The paragraph ids of the scenes in range are put into `records`. When the core picks memos that touch the range, memos of stickers attached to paragraphs are included too.
- The mark for the current participant's unconfirmed changes (`*`) is also put on paragraphs.

`resolveTarget` returns a name like "장면 2 의 문단 b3" (paragraph b3 of scene 2) for a para.

## 7. Screen

The frame of the current story screen (characters and places, the fact list, the scene list, stickers, dragging memos) stays as it is, and body text is added under each scene.

### 7.1 Body text under a scene

- Under a scene row, the paragraphs of that scene come in order. At first they are folded, showing only the number of paragraphs and the first line of the first paragraph, and pressing unfolds them. Folding is screen state, so it is not saved.
- But if there is an unconfirmed paragraph changed by the AI, or an edit box is open inside the body text, it is shown unfolded. What the person confirms goes only as far as what the screen drew (032 section 10.3), so AI changes are not passed on while folded. Body text where a paragraph or "+ Paragraph" was pressed stays unfolded even after the AI mark disappears on save. Folding is up to the person (2026-11-09).
- A scene without body text draws no line at all in the list view, so "+ Paragraph" is placed in the tools of the scene row as the place to write the first paragraph (2026-11-09).
- Pressing a paragraph opens an edit box. Saving sends `para.update`. "+ Paragraph" at the end of a paragraph is `para.add`, "Remove" on a paragraph is `para.remove`, and dragging the handle is `para.move`. It works the same way as the handle of a line.
- Marks (`[철수](n1)`) are handled the same way as in text line editing. When shown, they appear as names, and when editing, they follow the same rules as the text line edit box. There will not be many marks in novel paragraphs, so no separate editor is made.
- Unconfirmed changes by the AI are marked the same way as for text lines, and "Show the text before the change" is the same too.

### 7.2 Read through

A "List | Read through" switch is placed above the scene list. Read through hides the text lines of scenes and shows only scene titles and body text in order. You see it from start to end, like reading a novel. Paragraphs can be pressed and edited here too. There are no scene row tools. Each scene shows its title (number) and paragraphs, and if there is no body text, "(no body text)" and "+ Paragraph". It is screen state, so it is not saved.

### 7.3 Adopting

- The tools of a scene row have "Adopt" (hovering shows "Adopt from an output"). Pressing it shows the list of artifacts whose range includes this scene (newest on top, with when it was made and by which participant). Picking one previews that artifact's text for this scene, and then "Replace" or "Append" sends `body.adopt`. If the picked artifact has no text for this scene (a missing scene), the screen says so and shows no button. "Append" is shown only when there is body text (2026-11-09). The request is an ordinary operation request, and the artifact and scene are attached in the request's `artifact: { id, keys: [this scene] }` field (033 section 4.1). The screen adopts only by whole scenes. There is no picking part of the previewed text to adopt only that part. If there is already body text, it notes that replacing removes the current body text.
- "Adopt all from the latest output" is placed at the head of the scene list. It adopts all scenes of the newest artifact made by this screen's instance with `replace`. It sends without `keys`. Artifacts of other instances are not picked, because their scene keys do not match, so all would be skipped and refused. Pressing it does not send right away. It first shows "N scenes will all be adopted by replacing. In M scenes that have body text, the current body text will be removed", and sends with "Adopt all" (2026-11-09). It is used to adopt everything at once after getting a draft of the whole novel in one artifact.
- The screen reads with the host call `readArtifacts` (033 section 4.2). Called with no argument, it returns the list of artifacts of this work (id, generation, basis, unconfirmed, scenes in range, the name of the participant who made it `createdBy`, when it was made `createdAt`; which instance an artifact belongs to is noted in 033 section 4.2 as to be added). Given `{ artifact }`, it returns the `{ key, label, text }` sections of that artifact and the missing scenes. It only reads and makes no revision. Artifacts made by other instances of the same work can also be read.
- Adopting and sticker operations are plugin operations, so they work only when this instance is the editing instance (stage B of 032). In stage B, only the editing instance's screen appears on the main screen, so while the story screen is visible, that instance is the editing instance. The screen does not need to check separately. But it may overlap with the moment something was just moved from the other side, so if a `not_editing_instance` refusal comes, the screen shows that reason as it is. When a read only secondary view appears, the main part gives that instance `capabilities().edit = false` (032 section 10.2), so the screen follows that value and disables the buttons (Opus 2026-11-09). Reading and memos work anywhere.
- Even with the adopt button, 030 section 7.1, "the AI writes the text", stays as it is. The person chooses what to decide among the text the AI wrote. The AI can also call `body.adopt` when the person says "let's go with this".

### 7.4 Stickers

Stickers can be attached to paragraphs. Dragging and dropping and the default position are the same as when attaching to a line.

### 7.5 Highlight

On receiving the host's `focus`, the body text of that scene is unfolded and highlighted along with the scene row. Even when focus is released, it stays unfolded and the person folds it (2026-11-09). It is used to compare the current body text while looking at rewritten text in the artifact tab.

### 7.6 What came over to the story screen from stage B of 032

This is work that came over to the plugin side from the stage B implementation (8ea4c32) and Sol's review of the B implementation (Opus 2026-11-09). It is unrelated to body text, so it is done now on the story screen without waiting for the novel plugin.

- **Drawn basis notice** (032 section 10.3, Sol B review F1). For the basis sent with a move, the host uses not the basis it received but the basis the screen has finished drawing. The story screen puts `rendered: true` in the first `ready` it sends, and in `refresh()`, after finishing `render()`, it sends `{ aic: 1, event: 'rendered', base }` with the `base` of the concept read it drew. If drawing fails, it does not send. If a screen does not state this, the host uses the received basis as before, and a gap remains where AI changes that were received but not yet drawn are moved as if the person had confirmed them. The host test is `tests/e2e/drawn-base.test.ts`. The novel plugin's screen also sends the same notice.
- **The change record** shows all revisions, including those of other instances. A move committed by the AI's answer is written as "AI". The current screen stays as it is, and a mark will be added when a distinction becomes necessary.
- `pluginSnapshot` passes only the records of that instance (instance records and records of other instances are left out). The story logic does not use them.
- The third argument of `project` (my changes not yet in the common history) holds only changes owned by that instance (032 section 3.6, Sol B review F2). Revisions with no remaining change are left out, and revisions with other changes taken out have an empty `summary`. The story logic's `project` reads only `changes` from the third argument to add the * mark and does not read `summary`, so an empty text is fine (checked by Fable 2026-11-09). The summaries the screen shows come from `myPending`, `othersPending` and `readChanges` in the core response, and empty summaries are filtered out. The novel plugin's `project` also does not read `summary` of the third argument.
- **Read only secondary view** (999 section 3.1, 032 section 10.2). The core gives a read only instance `capabilities().edit = false`, and following that value is up to the plugin. A screen is opened as either an editing screen or a secondary view, and when it is moved the host draws it anew, so the story screen reads `capabilities()` once at the start (agreed with the core session, 2026-11-09). If false, it hides the editing tools (line tools, dragging, the buttons at the head, picking in collisions), does not open edit boxes, does not send operations, and says "read only view". Things that change the view (list and read through, order, world line chips, unfolding body text) stay. Until the core makes secondary views in stage E, it always gives true, so nothing changes for now. The screen check draws with the value changed to false. When the core decides how to notify about changes, that will be followed.

## 8. AI guidance

This is text added to aiGuide of `describe`. The current guidance stays as it is, and this is appended.

> The text lines of a scene decide what happens in that scene, and the body text is the novel prose of that scene. Both are decided things. When writing body text for the first time, or rewriting a whole scene, make an artifact with begin_generation so the person can see it, and when the person says to go with it, adopt it with body.adopt. Do not adopt an artifact unless the person asked to put it in directly. When fixing one or two sentences in a scene that already has body text, fix them with para.update. Leave the "decided body text" in the material text as it is, except where the person asked for a rewrite. A full read shows only the head of the body text. When body text is needed, read again with the scene id in scope. If you edited the text lines of a scene and the body text no longer matches them, ask the person whether to edit the body text too. Sentences in the body text are not fact lines. To make something written in the body text a fact of the world, move it to a fact line. An artifact before adopting is not a decided thing. Changes the person has not confirmed yet appear as text under "changes by other participants". Treat that too as text the person decided, and continue from it. When calling body.adopt, attach artifact to the apply_operation request, and put only the scenes to adopt in keys.

To `markGuide` is added "본문 문단은 메모와 말에서 [문단](b3) 처럼 가리킨다. 글 줄과 문단의 글 속 표시는 인물, 장소, 사실, 장면만이다" (point to body paragraphs in memos and speech like [문단](b3); marks inside the text of lines and paragraphs are only for characters, places, facts and scenes) (section 3).

What `keys` is, the core writes in the description of the `artifact` field of `apply_operation`: "keys are the section keys produced by prepareGeneration of the plugin that made that artifact (for story, scene ids)" (033 section 5, Opus 2026-11-09). So the guidance above does not repeat it and only says to put in the scenes to adopt.

## 9. Additions to the core, SDK and host

The changes outside the plugin are small, and all are general features, not used only for novels.

| Where | What | Why |
| --- | --- | --- |
| plugin-sdk, core engine | The `artifact: { id, keys? }` field of the `apply_operation` request and `CallContext.artifact = { id, unconfirmed, sections: [{ key, label, text }] }`. `usesArtifact: true` in the operation description. The cause `cause.artifact = { id, keys }` and the "operated with ... passed" text of `read_changes` | 033 section 4.1. Plugin logic cannot read the core's storage, so the core reads the artifact and passes it. Since it is a per-request field, the core knows the range and records it in the cause, without relying on the shape of the operation input (rawdev 2026-11-09). Other plugins that adopt picture or sound artifacts into their own records use the same method |
| Host connection | The `readArtifacts` call of the plugin screen. Returns the list of artifacts and the sections of one artifact. Read only. The screen's `applyOperation` passes the `artifact` field on as it is | 033 section 4.2. The adopt screen (section 7.3) |
| Core engine | With the same `dataVersion`, open even if the package version differs, and raise it with a common version revision the first time new code writes (section 10) | 033 section 4.3. Right now a difference gives `INCOMPATIBLE_VERSION`, so fixing a plugin makes old work impossible to open |

| plugin-sdk, core mcp | Add an introduction field `about` to the plugin description (`describe`). It is text that explains to the AI what can be done on this screen (section 17). The core gathers the id, name and `about` of each installed package and puts them in the MCP guide text and `describe_document` as a list of "plugins that can be used", and writes in the guide text "if the work in the conversation fits another plugin's screen, recommend that plugin to the user, and if they agree, add it with `add_instance`" | rawdev 2026-11-09. The current `aiGuide` is about how to use the screen, so the AI has no way to know which plugin to recommend, and there is no place to see the list of installed packages |

All three were decided by 033, and Opus builds them in stage B of 032 and after (section 13). The introduction field in the fourth row is what rawdev said on 2026-11-09, and it was passed on to the core session. This document only describes how the novel plugin uses it.

`interpretSelection`, `prepareGeneration`, `sections.content`, `focus` and sticker targets need changes only in the plugin, within the current contract. The core's memo picking, the comparison of section 6.5 and the validation of selections do not change.

## 10. Package and version

- No new package is made. `aic.story` is grown. Splitting facts and scenes in two would make two concept plugins with the same content, which does not fit the ownership rule of 999. 999 section 2 grouped the story screen as "novel, video, game, cartoon", so the title stays "Story", and the body text is what applies when the medium is text. When "decided things" of other media are needed, such as a video script or storyboard, record kinds will be added then.
- The version goes up to 0.2.0. `dataVersion` stays 1, because para is only an added kind and old records are read as they are.
- The current core refuses with `INCOMPATIBLE_VERSION` when the package version written in the instance record differs from the version in the manifest (engine.ts). Left as is, 0.2.0 could not open work made with 0.1.0. rawdev decided that it opens when `dataVersion` is the same (2026-11-08). The method is 033 section 4.3. The first time 0.2.0 code writes to work made with 0.1.0, the core puts a separate version revision into the common history and raises the version of the instance record, and the version is never lowered. After that, 0.1.0 code cannot write (`INCOMPATIBLE_VERSION`), and when it reads, the concept read gets the mark `incomplete: "older_plugin"` and a guide text, and generation is refused. Sol confirmed that giving para records to the 0.1.0 plugin leaves out only the body text with no error. No `migrate` is needed on the plugin side. `migrate` is made when `dataVersion` changes. This handling goes into stage B of 032 together (rawdev 2026-11-09).

## 11. Relation to the plan plugin

The plan plugin is built separately. What the novel plugin prepares for it is only what already exists.

- Scenes, text lines, paragraphs and nodes all have stable ids. Changing the order or the name keeps the id. A branch of plan can point to scene s2 or paragraph b7.
- `resolveTarget` returns a human readable name for every kind. Another plugin can show "scene 2: arrival".
- The shape of reads and references across instances is decided in stage 5, as in 999 section 3.1. At that time, there will be nothing to add to the novel plugin, or at most writing "what other plugins can read" in `describe`. It is not put into the design ahead of time now.
- If it looks like the plan needs to change while writing the novel, the AI leaves a core memo that points to that plan item, as in 999 section 3.1. It is not the job of this plugin.

## 12. Tests

The following are checked with the determinism test of the plugin logic (`checkDeterministic`) and unit tests without the core.

| Case | What is checked |
| --- | --- |
| Adopting one artifact | Each line becomes a paragraph, and empty lines are dropped. Adopting the same artifact twice gives the same paragraphs |
| replace and append on a scene with body text | replace removes all old paragraphs, and append adds after them. One revision |
| A removed scene among the passed sections | It is skipped and noted in the summary. If all scenes were removed, the plan refuses without changes, and no empty revision is made (033 section 4.1). Scenes that do not exist and missing scenes are refused by the core, so they do not reach the plugin (033 section 6) |
| `body.adopt` without `artifact` | `INVALID_INPUT`, no change |
| Summary of adopting | The number of paragraphs and method for each scene, and the skipped scenes, are in the summary. The unconfirmed change mark is on the core's "operated with ... passed" line and not in the summary |
| Removing a scene | Its paragraphs are removed too, and marks of that scene inside other paragraphs become plain text |
| Renaming a node | Only marked paragraphs follow, and paragraphs adopted as they were stay as they are |
| Full read and range read | Full shows only the head, range shows all paragraphs. JSON has everything in both |
| Material for a scene with body text | "Decided body text" is in the material, and the paragraphs are in `sections.content` |
| Artifact tab after editing one sentence of body text | That scene shows as "changed" (030 section 6.5, with no core change) |
| Picking a sentence in an artifact | The paragraph that holds that text appears as a candidate. Picking an old artifact after editing the body text gives no candidate |
| The person and the AI edit different paragraphs | No collision. Editing the same paragraph collides, by the current rule |
| A sticker on a paragraph | It attaches, and even if the paragraph is removed, the sticker stays as "target removed" (029 section 6) |
| Opening work made with 0.1.0 with 0.2.0 | It opens, and the first write makes a version revision first. After that, reading with 0.1.0 gives `incomplete: "older_plugin"`, and generation is refused. The core side tests are in 033 section 6 |

The hands-on experiment continues 031. It is one loop: make artifacts for two scenes and adopt them, the person edits one sentence directly on the screen, the AI sees it with `read_changes` and continues writing, and the AI of a new session reads the body text and writes scene 3. The key is whether a new AI with no conversation history keeps the "decided body text".

## 13. Implementation order

1. Plugin logic: the para record, the five operations, validate and extractRefs, project, prepareGeneration, interpretSelection, describe. Determinism tests and unit tests.
2. Core and SDK: the contract of 033. Opus builds version handling (033 section 4.3) in stage B of 032, and passing (section 4.1) and screen reads (section 4.2) right after B, before stage C (outside connections) (rawdev 2026-11-09).
3. Screen: body text under scenes, read through, adopting, stickers, highlight.
4. Hands-on experiment (section 12).
5. 0.3.0: section 16. Conversion of absolute time and calendars, world line and calendar records and operations, metadata, the view in the order things happened, and the band. Opus does it after the body text is done.

Item 1 is work inside the plugin package, so it does not wait for the core. But `body.adopt` runs inside the core only once `CallContext.artifact` exists, so before that, it is tried in unit tests by imitating CallContext. The adopt screen of item 3 is done after the host's `readArtifacts` exists. This plugin is not a second concept plugin but an extension of the first plugin, so it does not wait for stage 5 of 011 section 13. Once the design is done, Opus also implements items 1 and 3 (rawdev 2026-11-09, section 14). The drawn basis notice of section 7.6 is work for the current story screen, so it is done first, regardless of this order.

## 14. What rawdev decides

What rawdev decided (2026-11-08, 2026-11-09) and what remains open.

1. **Body text is kept as the plugin's records** (sections 2 and 3). Decided (2026-11-08). The 030 rule "an artifact is not a concept" stays, and only body text after adopting becomes a concept. On 2026-11-09, 999 section 2 was changed to "Artifacts are shared by the person, the AI and AIC ... An artifact chosen as the basis to continue from is adopted by the plugin into its own records". Sharing does not mean becoming a concept, and only what is adopted becomes a concept (033 section 8).
2. **Grow `aic.story` instead of a new package** (section 10). Decided (2026-11-08).
3. **How to open work of a different version**: open it when the dataVersion is the same. Decided (2026-11-08). The method is 033 section 4.3, and it goes into stage B of 032 (2026-11-09).
4. **The person can adopt on the screen** (section 7.3). Decided (2026-11-08).
5. **The field that passes the artifact is a per-request field, not operation input** (sections 4 and 9). Decided (2026-11-09). This document was fixed to match.
6. **Who implements**: once the design is done, Opus implements. Decided (2026-11-09). The core side follows the order of item 2 of section 13, and Opus also implements the plugin side (items 1 and 3 of section 13) after the design in this document is done. Of the 2026-11-08 rule "Opus does not design or implement plugins", the implementation part was changed by this, and design stays with Fable. When plugin side implementation starts is when rawdev says this design is done.
7. **Time ordering of facts and ordering of scenes** (section 16). Decided (2026-11-09). The ten decisions are in section 16.9.
8. **How the AI reads the person's unconfirmed changes**: let the AI read them too. Opus passed on that rawdev decided this (2026-11-09, 032 section 18, before commit). In the hands-on experiment (section 12), the body text the person adopted and the paragraphs they edited were not confirmed yet, so the AI saw them only as summaries, and the AI had to write the next scene first without knowing the body text of the previous scene. The core attaches, under each line of "changes by other participants" in the `read_concept` text, the content of the changed records (after the change for additions and edits, before removal for removals, canonical JSON, cut if one change passes 4,000 characters), and puts `withOthers` in the MCP JSON. Only reading grows. Merging, the basis, collisions, and the scope of AI consent for moves stay as they are. Nothing changes in this plugin. The JSON of a paragraph record is a Segment list, so marks show as `{ref}`, but it is readable, and a single paragraph rarely passes 4,000 characters. The guidance in section 8 adds "Changes the person has not confirmed yet appear as text under changes by other participants. Treat that too as text the person decided, and continue from it". This sentence is put into the plugin's aiGuide after the core starts attaching that text (032 section 18, after stage C). Putting it in earlier would make the AI look for text that does not exist yet (implementation session 2026-11-09). The core started attaching that text, and it was put into the story aiGuide the same day (before commit). Decided together: the `scope` field of both `read_concept` and `begin_generation` accepts a single id and a list.

## 15. Not decided

- Convenience for the person when editing marks inside paragraphs (input help where picking a name makes a mark). The text line editing method is used as it is, and help will be added if it is inconvenient.
- ~~Groups above scenes, such as chapters.~~ Decided in section 18 (0.4.0, 2026-11-11).
- The "decided things" of media other than text (video storyboards, game dialogue). Decided when a plugin or record kind for that medium appears.
- Limits on the character count of body text and the read size. Decided together with "a way to pass only the needed records when the work grows" of 017 section 4.7. The limit for a passed artifact (1MB) is in 033 section 4.1.
- Adopting only a selected part. For now, adopting is only by whole artifact or by scene (033 section 9).
- This plugin adopting artifacts that are not text (pictures). For now, only text is adopted (033 section 9).

## 16. Time ordering of facts and ordering of scenes (0.3.0)

This goes in as 0.3.0 after the body text (0.2.0) is done. Fable proposed it on 2026-11-09, and rawdev decided it (section 16.9). It was implemented and tried by hand on the same day (section 16.11). The Contents design documents (15 world lines, 16 global time) were used as reference, and the frame of time points and calendars follows 16. rawdev's words: "The feature that arranged facts by time was really useful. Bring over just the vertical arrangement by time. Let's design the listing of scenes differently from Contents. For the concept of eras, a calendar is needed. Have an absolute time that can express huge spans of time, and store every event based on absolute time. A world line uses a calendar to express absolute time as world line time."

### 16.1 What is brought over from Contents and what is not

Contents puts facts on one vertical column per world line, and draws them so the order in which they happened flows from top to bottom. A time point is a point on an axis, and a calendar is how a person reads and writes it. Changing the calendar does not change the stored facts. What rawdev actually used on the screen was one thing: **the vertical arrangement by time**. The rest of the screen, such as the columns of several world lines, connecting lines and the fact view, was not used (rawdev 2026-11-09).

| | Brought over | Not brought over |
| --- | --- | --- |
| Time points | One axis of absolute time. Every fact is stored in absolute time. A calendar is data, and a world line shows absolute time as its own time through a calendar (sections 16.2 and 16.3) | Marks of precision units, qualitative order (`before`, `during`), offsets ("end of A + 3 days") |
| Arrangement | Facts from top to bottom in the order they happened. Facts without a time point are gathered at the bottom. Long stretches of time with no facts are shortened into a band (section 16.7) | One column per world line (several columns), horizontal lines for shared facts, cause arrows |
| Screen | The fact list itself is the vertical time arrangement. World lines are tags and filters | Fact view, world line view, a separate calendar screen, a to-make list, the number of scenes covered |
| Links | Which facts a scene deals with is said by the scene's metadata (section 16.4) | Link objects (`tells`, `on_line`, `causes`) and link memos. Fact causes are not kept because the concept is vague (rawdev 2026-11-09) |

### 16.2 Absolute time

#### 16.2.1 Axis and values

- One work has one time axis. A time point is a **number of nanoseconds** on that axis, a signed integer. There is no limit on its range. A scene written in microseconds and a chronicle written in hundreds of millions of years may be mixed in one work.
- Code calculates with `BigInt`, and records and JSON hold it as **decimal text** (`"-315569520000000000000000000"`). As a JSON number, values over about 9 quadrillion would break.
- 0 on the axis is 0 o'clock on 1 January 1970 of the Earth calendar. A work set in the real world needs to set nothing, and for a work in another world, the calendar of the world line sets where on the axis its own year 1 is (section 16.3). The axis itself never needs to move.
- Decimals and real numbers are not used. All calculation is in integers, so the same input always gives the same result.

#### 16.2.2 What is stored on a fact

`time` is added to the fact row (row, `list: "fact"`).

```
time?: {
  lo: string;       // absolute time, start of the range
  hi: string;       // absolute time, end of the range (not included)
  written: { world: string | null; text: string };   // the text the person or AI wrote, and the world line chosen at that time
}
```

- One value is a **range**. "제국력 65300년" (Imperial year 65300) runs from the start of that year to the start of the next year, and "65300년 3월 4일" (65300, March 4) is that one day. The width of the range goes down to the unit written, so there is no separate precision.
- Order is set by `lo`, and by `hi` when equal. So "65300년" comes before "65300년 3월".
- `written` is exactly what was written. Even if the calendar changes and the shown text differs, what was written stays.

#### 16.2.3 Writing and showing

- The person and the AI write it as text. It is the input `time: { text, world? }` of `row.update`. The plugin reads the text with the calendar used by the world line in `world`, calculates `lo` and `hi`, and stores them. If `world` is left out, it is the fact's first world line, or the work's default calendar if there is no world line (section 16.3.4). `null` removes the time point.
- The calendar sets the shape of the text. For the Earth calendar it is "1999년 12월 31일 23시 5분" (11:05 pm, 31 December 1999), and for the Imperial calendar "제국력 65300년 3월" (Imperial year 65300, March). Write from the largest unit and stop at the unit you want. Large numbers may take 만, 억 and 조 (ten thousand, hundred million, trillion), as in "3억 년 전" (300 million years ago). "쯤" (about) and "?" stay only in the text and do not affect the range.
- **Text that cannot be read is refused** (`INVALID_INPUT`, `time_unreadable`. rawdev 2026-11-09). If absolute time cannot be calculated, there is nothing to store. The refusal summary gives an example of the shape for that calendar (like "제국력 65300년 3월 4일"). Text like "the morning of the second day" goes in a text line, not as a time point.
- When shown, the text is made from absolute time in **the viewer's calendar**. When one world line is chosen for viewing, it is that calendar. When viewing all, each fact uses the calendar of its own first world line, and facts without a world line use the work's default calendar. So a fact that belongs to two worlds shows differently, "제국력 65300년" or "개항 151년" (year 151 of the port opening), depending on which world line it is viewed from. The value is one.
- When a calendar is edited, the stored absolute time stays and only the shown text changes (the principle of Contents 16). If the person wants "the year to stay as it was", they write the time point again. No check notice is given.

#### 16.2.4 Operations and checks

- `time` goes into the input of `row.update` and `row.add` (section 16.2.3). Summary: "시각 바꿈(f3): 제국력 65300년" (time changed (f3): Imperial year 65300).
- Changing a time point is a content change of that row, so it is an ordinary revision. If the person and the AI change the time point of the same fact differently, it is the current collision on the same record.
- `row.move` now only changes the order among facts without a time point. Doing `row.move` on a fact with a time point is not refused. Only `order` changes, and the shown position stays. The summary says "시각이 있어 위치는 바뀌지 않음" (it has a time point, so the position does not change).
- `validate`: a notice if the world line or calendar the time point refers to was removed (`time_world_gone`). The time point itself is absolute time, so it is still used and shown in the default calendar.
- In the text of a read (`project`), facts come out in **the order they happened**. Facts with a time point come first in order, followed by facts without a time point in `order` order. Each fact is preceded by its shown text: `f3 (제국력 65300년) 황제가 죽는다`. `time: { lo, hi, shown: string, written } | null` is added to `facts[]` in the JSON.
- In the material text of `prepareGeneration` too, facts are in the order they happened and carry time points. The `sections[].content` of an artifact belongs to scenes, so it does not change.

### 16.3 World lines and calendars

#### 16.3.1 World lines

A world line is the flow of the world the facts belong to. It reads and writes absolute time with its own calendar.

| Kind | Prefix | Content |
| --- | --- | --- |
| **world** | **w** | name, calendar (id of a calendar record), note |

- A fact belongs to world lines through the metadata `worlds: string[]` (the same metadata frame as section 16.4). If there are two or more, it is a fact spanning two worlds. It may be empty.
- In a work with no world lines at all, every time point is written and shown in the work's default calendar (section 16.3.4). Once a world line is made, tags and calendars come into play from then on. A novel set in the real world does not need to make world lines.
- Operations: `world.add { name, calendar?, note? }`, `world.update { world, name?, calendar?, note? }`, `world.remove { world }`. Removing takes it out of the `worlds` of facts, and time points written with that world line stay as they are and are shown in the default calendar.
- The idea of keeping world lines as a branch of node (option (a) in the earlier draft) is dropped. A world line must have a calendar, so its shape differs from a node. Tags and filters (section 16.3.5) stay as they are.

#### 16.3.2 Calendars

A calendar is data. Calendars that run code (formulas, scripts) are not accepted. The plugin reads and interprets one set of JSON.

| Kind | Prefix | Content |
| --- | --- | --- |
| **calendar** | **cal** | The data below |

```
{
  name: "제국력",
  epoch: "<절대시간>",                 // where on the axis 0 o'clock on 1 January of year 1 of this calendar is
  secondNs: "1000000000",              // 1 second of this calendar = how many nanoseconds. Integer
  day: [ { name: "시", count: 24 }, { name: "분", count: 60 }, { name: "초", count: 60 } ],   // units within a day, largest first
  months: [ { name: "1월", days: 30 }, ..., { name: "13월", days: 30 } ],                      // the months of a year. Lengths may differ
  leap?: [ { rule: "4,!100,400", month: 2, days: 1 } ],                                         // leap year rule. Optional
  eras?: [ { name: "제국력", start: "<절대시간>", direction: 1 }, { name: "제국 이전", direction: -1 } ]   // eras. Without them, years counted from epoch
}
```

- Things like 13 months a year, 26 hours a day and 100 minutes an hour are done with `months` and `day`. For a planet whose day length differs from Earth, `secondNs` sets the length of a second. A second must be an integer multiple of a nanosecond.
- The leap year rule is the interval formula of Contents 16 as it is. Looking at terms from the largest interval, the first term that divides the year evenly decides, and if that term has `!`, it is a common year. The first version accepts only adding one day to one month in a leap year.
- Eras (`eras`) are ways of naming years. There can be an era that goes forward from `start` (year 1, year 2, ...) and an era that goes back before `start` (1 year before, 2 years before, ...). Without eras, the year of `epoch` is year 1, and the years before it are written as year 0, year -1.
- Worlds with different year 1 (the example of Contents 15) are kept as two calendars with the same frame and only a different `epoch`. Copying a calendar and changing only `epoch` is one button on the screen.
- Operations: `calendar.set { calendar?, data }` makes or edits. If the data is wrong (`months` is empty, a second is not an integer multiple, the leap year rule cannot be read), it is `INVALID_INPUT`. `calendar.remove { calendar }` works only when no world line uses it.
- When a calendar is edited, only the shown text of the facts of world lines using it changes (section 16.2.3).

#### 16.3.3 Built-in calendar

The plugin has one **Earth calendar** inside. Its id is `earth`. It is the proleptic Gregorian calendar (no year limit, leap year rule `4,!100,400`), 0 on the axis is 0 o'clock on 1 January 1970, and its eras are "기원전" and "기원후" (BC and AD; AD is not shown). It cannot be edited but can be copied. Giving `data.base: "earth"` in `calendar.set` lets you write only the fields to change on top of the Earth calendar, and the merged result is stored (later edits to the base are not followed, the same as J4 of Contents 16).

#### 16.3.4 The work's default calendar

This is the calendar used by facts without a world line and by time points written without choosing a world line. It is `defaultCalendar` of one plugin settings record (prefix `cfg`), and if empty, it is `earth`. Operation `calendar.setDefault { calendar }`. Changing it changes only the shown text of those facts.

#### 16.3.5 Screen: one vertical column and tags (decided: start with tags)

- There is always one vertical column. There is no column per world line.
- The names of the world lines a fact belongs to are attached at the head of the fact card as colored tags. A fact spanning two worlds has two tags.
- There are world line chips at the head of the fact list. Picking one leaves only the facts that belong to that world line, and every time point is shown in that world line's calendar. With nothing picked, all facts show, each in the calendar of its own first world line.
- World lines and calendars are made and edited in a small panel opened by the "World lines" button at the end of the chip row. Choosing a world line's name and calendar, and editing a calendar's data (name, months and day counts, units of a day, eras, year 1), are there. There is no separate screen.
- Showing facts of unpicked world lines folded into thin lines (option (c) in the earlier draft) will be added when needed.

#### 16.3.6 Properties of conversion and tests

- Breaking absolute time into a calendar date and combining it back into absolute time gives the value rounded down to the written unit (`parse(format(t)) == floor(t)`). This is checked with random time points and random calendars.
- The Earth calendar is checked with known dates (1 January 1970 = 0, 29 February 2000, 1 BC).
- The determinism test, where the same input gives the same result, is the same as for other operations.

### 16.4 Scene metadata (decided: introduce the concept of a metadata UI; the first fields are the three below)

#### 16.4.1 What it is

A scene row now has only a title and text lines (what happens). **Metadata** is added to this. These are set fields about the scene. Unlike text lines, their shape is fixed, so the screen edits them with pickers and the plugin uses them to calculate order and ranges. Which facts a scene deals with is said by this metadata, not by marks in text lines. The text line mark `[황제의 죽음](f3)` stays as a reference inside the text but is not used as a link.

The first fields are three (rawdev 2026-11-09, as recommended). Whether to add place is decided after writing one novel. After writing one, it was decided not to have a place field (section 16.9 item 13, section 16.12).

| Field | Value | Meaning | Use |
| --- | --- | --- | --- |
| `facts` | A list of fact row ids | The facts this scene deals with. May be empty | The position of the scene in the view in the order things happened (section 16.5), and "the facts this scene deals with" in the material text |
| `pov` | One node id or none | Point of view character | Tells apart scenes that write the same fact through different eyes. "시점: 철수" (point of view: Cheolsu) in the material text |
| `time` | The same shape as `time` of section 16.2.2 | The in-story time of the scene itself. Used only for scenes that deal with no facts | Section 16.5 |

Facts also have metadata in the same frame. Its one field is `worlds` (section 16.3.1).

- It is stored in the row content as `meta?: { ... }`. Old records are read as having no metadata.
- The references are soft references. When a fact is removed, it drops out of `facts`. When a character is removed, `pov` becomes empty. When a world line is removed, it drops out of `worlds`. `validate` gives a notice. It is the same rule as for sticker targets.
- The order of `facts` and `worlds` has no meaning. On the screen and in reads, they show in the order things happened and in name order.

#### 16.4.2 Screen

- Under the title of a scene row there is one line of metadata: `사실: 황제의 죽음, 즉위 | 시점: 철수 | 시각: 제국력 65300년(사실에서)` (facts: death of the emperor, coronation | point of view: Cheolsu | time: Imperial year 65300 (from facts)). When a field is empty, it shows faded as "No facts" or "No point of view". Unlike body text, it does not fold and is always visible.
- Pressing a field opens a picker. For facts, several are picked from the fact list (in the order things happened, with time points). For point of view, one of the character nodes is picked. For time, a world line is picked and the text is written. Saving sends it as `meta` of `row.update`.
- For the fact metadata `worlds`, pressing the tag on the fact card opens a picker.
- In read through (novel.md section 7.2), metadata is not shown.

#### 16.4.3 Operations and reading

- `meta` is added to the input of `row.update`. Giving a value for a field changes it, and `null` removes it. Fields not given stay as they are. Summaries: "장면 2 의 사실: 황제의 죽음, 즉위" (facts of scene 2: ...), "장면 2 의 시점: 철수" (point of view of scene 2: Cheolsu), "사실 3 의 세계선: 제국" (world line of fact 3: Empire).
- `meta` can also be set when making with `row.add`.
- In the text of a read (`project`), the metadata is written in one line at the head of the scene: `2. (s2) [사실 f3, f2. 시점 n1. 제국력 65300년]`. In JSON it is `scenes[].meta`, the calculated `scenes[].time`, and `scenes[].timeFrom: "own" | "facts" | null`.
- The material text of `prepareGeneration` gives "the facts this scene deals with" and "point of view" for each scene.

### 16.5 Listing scenes (differently from Contents)

Contents puts scenes on a flow board (three axes: resolution, narration order, point of view lanes), links scenes and facts with `tells` link objects, and places scenes in reading order on the left vertical column of the world line board, so the difference between the two orders is seen where lines cross. None of those three are used here.

#### 16.5.1 A scene's time comes from two places

- If the metadata has `time`, it is that.
- If not, it is the time of the earliest fact among `facts`. If it deals with several facts, it is the range from the earliest to the latest.
- If neither, it is a scene without a time.

#### 16.5.2 Two orders, one list (decided: one board with scenes attached beside the vertical column of facts)

The order of the scene list is, as now, **reading order**, the order of the novel. The body text (read through) is in this order too. A view in **the order things happened** is added to this. It is switched with "Reading order | Order of events" at the head of the scene list. It is screen state, so it is not saved.

The view in the order things happened attaches scenes to the right of the vertical column of facts.

```
 사실(일어난 차례)                        장면
 ───────────────────────────────         ──────────────────────────
 f1 [제국] 제국력 65299년 황제가 병든다     3. 병상 (시점 영희)
 f3 [제국][항구] 제국력 65300년 황제가 죽는다   1. 장례 (시점 철수)
                                           4. 소문 (시점 영희)
                                           6. 황제의 마지막 (시점 황제)
 f2 [제국] 제국력 65300년 3월 즉위           2. 즉위식 (시점 철수)  ~ f5 까지
 ≈ 40년 비어 있음
 f5 [제국] 제국력 65340년 철수가 죽는다
 ─── 시각 없음 ───
 f4 철수는 왼손잡이다
                                           5. 산책 (시각 없음)
```

- **Several scenes for one fact.** Scenes that deal with the same fact stack up beside that fact in reading order. Scenes where the in-story point of view changes so the same event is written through several eyes gather here (rawdev 2026-11-09). The card shows the point of view character so you can see what differs.
- **Several facts for one scene.** It is placed beside the earliest fact with "~ f5 까지" (up to f5). It is not stretched vertically.
- The scene card shows its reading number. Where numbers go down from top to bottom is a flashback, and where they skip is a flash forward. No judgment or mark is made.
- Picking one world line chip leaves only the facts of that world line and the scenes that deal with those facts.
- Scenes without a time come under "No time" in reading order.
- In this view too, a scene can be pressed to unfold its text lines, metadata and body text. Changing scene order (`row.move`) is done only in the reading order view. Dragging a scene and dropping it beside a fact adds that fact to `facts`. This is the only drag in this view.

#### 16.5.3 Differences from Contents

| | Contents | Here |
| --- | --- | --- |
| Link between scenes and facts | `tells` link objects and memos | `facts` of the scene metadata. How it is told differently is in `pov` and text lines |
| Where scenes are | The flow board (three axes), the scene column of the world line board | One scene list with two orders (reading, events) |
| How to see the difference in order | Crossing lines | The reading number on the scene card |
| World lines | One vertical column per world line, shared facts as horizontal lines | One vertical column, world lines as tags and filters |
| Time points and calendars | The frame of 16 | The same. Calendar editing is a small panel, not a separate screen |
| Causes | `causes` arrows | None |

### 16.6 Reading and AI guidance

Text added to aiGuide:

> A fact can have an in-story time point. Write the time point in the calendar of the world line. For the Earth calendar, write it like "1999년 12월 31일", and for another world, write it with that calendar's era and units, from the largest unit, like "제국력 65300년 3월". It is stored as absolute time, so the fact stays the same even if the calendar changes. Facts with a time point are listed in the order they happened. Which world a fact belongs to goes in the fact's metadata worlds, and which facts a scene deals with and through whose eyes it is seen go in the scene's metadata facts and pov. Put in facts only the facts that actually happen inside that scene. Do not put in background facts that characters only recall or mention in words. If you do, the scene's time widens to cover that background. A scene's time comes from its facts, so do not write it separately. Write a scene's time only for scenes that deal with no facts. If the person says "that happened after the war", it means editing the fact's time point, not changing the order of scenes. The calendar is set by the world of the story. Unless the person says otherwise, write in the default calendar, the Earth calendar (Gregorian), and tell the person you wrote in that calendar. If the person wants a special calendar, make it to fit with calendar.set (you may write only the fields to change on top of the Earth calendar), and tell the person the shape of the calendar you made. If there is only one world, do not make a world line, and set that calendar as the work's default calendar with calendar.setDefault. Make world lines when there are two or more worlds with different calendars or flows.

- The calendar sentences were decided by rawdev on 2026-11-09 (section 16.9 item 11). The first sentence, "show it to the person first", was vague in the hands-on experiment (section 16.11): it was unclear whether it meant permission before making or showing after making. Permission is not asked first. The person is told after it is made.
- The sentence about using the default calendar instead of a world line when there is one world was recommended by the implementation session, after the hands-on experiment showed there was no rule for it (rawdev said "as recommended", 2026-11-09). The AI in the experiment made a world line for a single world, and the default calendar stayed Earth.

### 16.7 Gaps of time with no facts (decided: from ten times the usual gap)

Vertical position is order, not elapsed time. Then an empty hundred years and an empty day get the same spacing, and long gaps are not visible. It is done as follows.

- If the absolute time difference between two neighboring facts is more than ten times the **usual gap** of this work (the median of the differences between facts with time points), one horizontal band is placed between them with "≈ 40년 비어 있음" (≈ 40 years empty). Ten times is the starting value and a screen constant. It will be changed with use (rawdev 2026-11-09, as recommended).
- A band is half the height of one card. However long the gap is, there is one band and its height is the same. A gap of a hundred million years and a gap of forty years look the same size but are told apart by the text.
- All other spacing is equal. Cards are not spaced in proportion to time. With proportional spacing, cards would bunch up and scatter in a long work and be hard to read (the same reason Contents removed time distance layout in instruction 156).
- The band text is written in the units of the viewer's calendar, with large numbers shortened ("≈ 3억 년", "≈ 1.2만 년"). Gaps under a year are "≈ 40일", "≈ 6시간" (≈ 40 days, ≈ 6 hours).
- The band continues at the same height in the scene column.

### 16.8 Records and version

- Record kinds added: world (`w`), calendar (`cal`), settings (`cfg`). `time` and `meta` are added to the content of row. Whether the prefixes clash with the core is checked during implementation (what the core uses is in novel.md section 3).
- Old records are read as having no `time` and `meta`. dataVersion stays 1.
- It is independent of the body text (0.2.0). It goes in as 0.3.0 after the body text is done (rawdev 2026-11-09).

### 16.9 What rawdev decided (2026-11-09)

1. The order of facts is set by the plugin reading the written text. The text is read with a calendar and stored as absolute time (section 16.2).
2. Have one absolute time that can express huge spans of time, and store every event based on absolute time. A world line uses a calendar to express absolute time as its own time (sections 16.2 and 16.3).
3. Scenes are placed beside the fact listing. One fact can be used by several scenes (in-story point of view changes). Section 16.5.2.
4. Introduce the concept of a scene metadata UI (section 16.4). The link between scenes and facts is the metadata `facts`, not marks in text lines. The first fields are three for scenes (facts, pov, time) and one for facts (worlds).
5. Implementation is done as 0.3.0 after the body text (0.2.0) is done.
6. No fact causes. The concept is vague.
7. Time with no facts gets a band that shortens the gap. The threshold is from ten times the usual gap (section 16.7).
8. When there are several worlds, start with world line tags on one vertical column (section 16.3.5).
9. Time text that cannot be read is refused, with an example of that calendar's shape (section 16.2.3).
10. The first scope of calendars goes up to the number and length of months, units within a day, the length of a second, leap years (one day in one month), eras, and year 1 (section 16.3.2). Days of the week, days outside months, moon phases and seasons are put off.
11. The calendar is a matter of the story's world. The AI uses the Gregorian calendar (Earth calendar) by default and tells the person. If the person wants a special calendar, the AI makes it to fit and tells the person (2026-11-09, after the hands-on experiment). The guidance in section 16.6 follows this.
12. What remained after the 0.3.0 implementation and the hands-on experiment (section 16.10) goes by the recommendation to decide "after writing one novel" (2026-11-09).
13. **AIC does not set narrative perspective and place as fields** (2026-11-09, after the one-novel experiment). Through whose eyes it is seen, from where it is viewed, and when and where it is told (the frame of a flashback) are delicate matters the writer handles sentence by sentence, and setting them with a few fields makes the narration clumsy. No place field and no fields for the time and place of narration are made. Such things are written in people's words in the scene's text lines. Metadata fields are kept to what is needed to calculate order (the facts dealt with, time). Point of view (pov) already exists and stays. Scene time within the same fact is also covered well enough by text lines, so 0.4.0 does not open it. rawdev's words: "This seems like a really delicate problem. I don't think it's something aic should decide clumsily."
14. **Versions of a story are shown as world lines, and scenes also belong to world lines** (2026-11-10, after bringing in one novel from Contents). A version is not kept as a separate concept (splitting the whole work by version). Each version gets a world line, and facts used in both versions are put in both world lines. Scenes get meta.worlds to say which version they belong to, and filtering by world line filters facts and scenes together, giving the reading order of each version. Comparing and merging versions overlaps with the core's records, and will be decided if there comes a need to carry several versions side by side for a long time. rawdev said to do it as recommended (section 16.13).

### 16.10 What is put off

(The list below stays as is. In the hands-on experiment, the AI could not write "winter" as a time point and left it only in a text line, because seasons are put off.)

- Fields to add to the metadata (place, mood, length). After the one-novel experiment, it was decided not to have them (section 16.9 item 13). Things about narration are written in text lines.
- Days of the week, days outside months, moon phases and seasons. They are used only for display, so they will be added to calendars later.
- A view that folds facts of unpicked world lines into thin lines.
- Sharing the axis with other works (several works sharing one world). Looked at after reads between plugins are decided (novel.md section 11).

### 16.11 Implementation (0.3.0) and what the implementation decided

0.3.0 went in with f9eaf52, and the fixes after the hands-on experiment are 4f852bc (2026-11-09). Calendar calculation is separate, in `logic/calendar.ts`. This section covers what the design above did not decide, so the implementation decided it.

**Records and operations**
- The kind name of the settings record is `settings` (prefix `cfg`), and there is one per work. `calendar.setDefault` makes it if it does not exist and edits it if it does.
- `row.update` changes only the given fields (title, time, meta). With no field at all, it is `INVALID_INPUT`. In 0.2.0, leaving out title emptied the title. To empty the title, send title as empty text.
- Giving `time` to a scene is refused with a note to use meta.time. Giving time in a fact's meta is refused with a note to use time.
- The "first world line" used when the world of a time point is left out is the first world line in name order (the order of meta has no meaning, section 16.4.1).
- The epoch of `calendar.set` and `eras[].start` also accept text `{ text, calendar? }` instead of absolute time strings. Without calendar, it is read with the Earth calendar. Calendar editing on the screen uses this. To remove leap years and eras inherited from `base`, give `null`.

**Calendar calculation**
- The leap year rule is counted in the calendar's own years (year 1 is the first year). So if the Earth calendar is copied and year 1 is moved, 29 February goes out of line with the Earth calendar unless year 1 is year 1 + 400k of the Earth calendar. This is as designed, but a person may be surprised.
- The start of a year is calculated directly from a table over the leap year cycle (the least common multiple of all intervals, up to 100000 years). Even 300 million years does not step through years one by one.
- A forward era with no start counts from year 1. The Earth calendar's "기원후" (AD) hides its name only when year 1 of that era is the same as year 1 of the calendar (because leaving out the name in a copy where only year 1 moved would be read as a different year).
- A unit name that contains "쯤", "?", leading or trailing spaces, or starts with a digit cannot be read back, so the calendar check refuses it. The large number units are 만, 억, 조 and 경. "300년 전" (300 years ago) is read with a backward era.

**Soft references and reading**
- facts, pov and worlds of the metadata, and the world line of a time point, are soft references. When a target is removed, the core gives the notice "the target it pointed to was removed" and the row stays. Each time the row is written, removed ids are taken out. The world line picked when writing a time point (`written.world`) is kept even if it is removed. This is to show exactly what was written.
- The usual gap is the median of the lo differences between neighboring facts with time points, counting only those larger than 0. 0 is left out so that no band appears even if many facts have the same time. When viewing all, the band text is written in the units of the calendar in which the fact after the band is shown.
- Read text: at the head of a fact row, `[시각 제국력 65300년. 세계선 제국(w1)]`, and at the head of a scene, `[사실 f3, f2. 시점 철수(n1). 시각 제국력 65300년 ~ f5 까지(사실에서)]`. A "world lines and calendars" section exists only when there are world lines or calendars, and the calendar row lists the day counts of the months, leap years, year 1 (as a date of the Earth calendar), and eras with their starts. For 0.2.0 work, the read text stays the same.
- Under each scene in the generation material, the lines "이 장면이 다루는 사실:" (facts this scene deals with:) and "시점:" (point of view:) are added. `sections[].content` stays as it is, so changing metadata does not make old artifacts show as "scene changed".
- Screen JSON: `facts[].time { lo, hi, shown, written, shownIn }`, `facts[].meta.worlds`, `scenes[].meta`, `scenes[].time`, `timeFrom`, `timeTo`, `worlds`, `calendars` (including the Earth calendar, epochText), `defaultCalendar`, `timeline` (the arrangement and bands when viewing all and for each world line).

**Screen**
- World line chips filter the fact list and the view in the order things happened. They do not filter the scene list in reading order.
- The calendar edit box shows fields only when the eras have the shape "one counting from year 1 and one before it" and there is one leap year rule. Otherwise it leaves the calendar as it is and says "tell the AI to edit it". This is so the screen does not change a calendar made by the AI without the AI knowing.
- Facts with a time point have no drag and no up and down buttons. Scenes unfolded in the view in the order things happened also have no reorder tools.

**Tests**: `tests/e2e/story-calendar.test.ts` (17 calendar calculations, including random round trips and comparison with Date), `tests/e2e/story-time.test.ts` (7), and 6 screen check steps.

**Hands-on experiment (2026-11-09)**: a new AI that did not know the design was given only how to call MCP and the person's words. The person's words were "The Imperial calendar has 13 months, 28 days each month, no leap years. In the winter of 299 the emperor falls ill, dies in February 300, coronation in May of the same year, Cheolsu dies in 340. Scenes in the order: funeral (Cheolsu), coronation (Cheolsu), sickbed (Younghee, flashback), funeral (Younghee)".
- Following the guidance, the AI made a calendar and a world line, and wrote Imperial calendar time points on four facts. It gave scenes the facts they deal with and their point of view, and did not write scene times. The two funerals dealt with the same fact through different eyes. "Winter" and "about 40 years" were left only in text lines.
- Findings and handling: (1) The calendar row said only "1년 13달" (13 months a year), so 28 days, no leap years, year 1 and eras could not be confirmed. The calendar row was changed to list them all. (2) There was no explanation of the data shape of calendar.set. It was written in the operation description. (3) Spacing in a summary ("새 장면 의"). (4) The units of bands when viewing all. (5) Several step summaries of one request running together without separation, and the guidance for the "*" mark, are the core's part, so the core session was told. (6) rawdev decided the meaning of "show it to the person first" and the rule when there is one world (section 16.6, section 16.9 item 11).

### 16.12 One-novel experiment (2026-11-09)

This experiment is for "decide after writing one novel" in sections 16.10 and 15 (rawdev said to do it as recommended). On top of 0.3.0 (after 4f852bc), a new AI that did not know the design was given only how to call MCP and one paragraph of the person's words. The person's words: "Short story 'The Lighthouse Keeper's Winter'. An old lighthouse keeper on a remote island and a young sailor who brings the supply boat every winter. A small island in the southern sea in the 1990s; in the last winter the lighthouse is automated and the keeper leaves the island. Six to eight scenes, moving between the island, the boat and the inside of the lighthouse. Organize it, and make a body text draft for each scene as an artifact."

- In one request, the AI made eight characters and places, five relations, eleven facts (ten with Earth calendar time points), and seven scenes (with the facts they deal with and point of view), and made an artifact for each scene (art1 to art7, 6 to 8 paragraphs per scene). It did not adopt them, and the person role adopted all seven (52 paragraphs). Nothing was said about the calendar, so it told the person it wrote in the Earth calendar (as the guidance of section 16.6 says).
- At first the AI also put background facts (taking up the post, the father's retirement) in the scenes' facts, so the scene time widened to "1968년 3월 ~" (March 1968 ~), and it narrowed them on its own to facts happening inside the scene. "Only facts that actually happen inside the scene in facts" was added to the guidance (section 16.6).

What the AI said it had no place to write, and the recommendations (rawdev did not accept the field recommendations in 1, 2 and 3 below. Section 16.9 item 13):
1. **The place of a scene**. The person said "moving between the island, the boat and the inside of the lighthouse", but there was no place field, so it was left only as marks in text lines, and you could not see at a glance whether places alternate. Recommendation: add `place` (one place node) to the metadata. It is the first candidate section 16.4.1 left for "decide after writing one novel", and this experiment is the basis.
2. **Time of day within the same fact**. Scenes 6 (morning) and 7 (dusk) deal with the same fact (the day of leaving), but a scene that deals with facts cannot have a scene time, so the difference is only in text lines. Recommendation: allow meta.time even when a scene deals with facts, and in that case the scene time must be inside the range of the fact (a notice if outside). In the view in the order things happened, scenes beside the same fact are stacked in the order of that time.
3. **Flashback scenes**. Scene 3 recalls in 1997 something from 1983, and putting in both facts made the time "1983년 12월 ~ 1997년 1월" (December 1983 ~ January 1997). Recommendation: for now, keep the guidance above (only facts that happen). A field to mark flashbacks separately will be decided if it comes up again in a second experiment.
4. **Details only in artifacts** (things newly made in the draft, such as Dog Rock and log sentences). They were not adopted yet, so they were not raised to facts, and because of the guidance "do not push it off to memos", they were not put in memos either. It was handled by asking, after the person adopted, whether to move them to facts (written in the report). Recommendation: the current guidance is enough.
5. **Continuity between scenes**. When each scene is generated separately, the material does not include the artifact of the previous scene, so the continuity of scene 7 recalling what happened in the scene 2 draft existed only in the AI's head. After adopting, the "decided body text" goes into the material, but there is no continuity among several artifacts before adopting. Recommendation: guide it to generate several scenes at once (a scene list in scope; the core's begin_generation description is responsible for this).
6. **Chapters**. For a short story of seven scenes, no one said they were needed. Recommendation: leave them put off.
7. The work's title and style policy were gathered in the one work intent field, and the characters' ages were written in node descriptions. The current shape is enough.
8. Sent to the core: guidance that the scope of begin_generation accepts a list, a way to read the artifact list again through MCP, the meaning of `unconfirmed` and `human_words`, and the one-line summary in my change list getting as long as about 8 thousand characters.

The core applied these by rawdev's decision (6ed732d, 23c4b72). Items 5 and 8 went in as the core GUIDE and the scope description of begin_generation ("several continuing sections (scenes, for story) are made at once as a list"), MCP `read_artifact` (left out, it lists; given, it returns the material text, the body text and what changed after making; the host `readArtifacts` also has a `material` field), sentences about `unconfirmed` and `human_words` in the GUIDE, and cutting the one-line list summary at 300 characters and pointing to `read_history`. The two sent from the 0.3.0 hands-on experiment (splitting step summaries with periods, and "when a person operates, it goes in up to what that person saw; it is not sent again" in the explanation of `*`) went in the same way. Compared with the story guidance, nothing conflicts. The story guidance does not say to split generation per scene, and `body.adopt` picks only the scenes to adopt with `keys` even from an artifact of several scenes. The decision of section 4 that the plugin does not read `unconfirmed` also stays. So nothing was changed on the story side (checked with 50 story tests and the screen test).

### 16.13 World lines of scenes (0.3.1, 2026-11-10)

This came up while bringing one novel from Contents into AIC. That novel writes one part in two versions, and Contents kept a world flow (world line) and an upper plan for each version. The facts were moved as they were into 0.3.0 (the 10 common facts into both world lines, and facts only in one version into that world line only). The scenes were brought in without chapters (the upper plan), so the scenes of the two versions were mixed in one list, and you could not tell which version a scene belonged to. rawdev decided it as section 16.9 item 14.

- `worlds` (a list of world line ids) is added to scene metadata. It is a soft reference like `worlds` of facts, and it drops out when a world line is removed.
- The world lines a scene belongs to are the written `worlds` if present, and otherwise the world lines of the facts it deals with (`facts`), gathered. It is written when facts do not split the versions, such as a scene that deals only with common facts.
- Filtering with a world line chip on the screen leaves, along with the facts, only the scenes of that world line. It is the same in the list, read through, and the view in the order things happened. Scene numbers keep the numbers of the whole list. While filtering, "세계선 ○○ 의 장면만 보입니다" (only scenes of world line ○○ are shown) and a show all button appear above the scene list.
- A world line field appears in the one-line scene metadata. If no world line is written, the world lines from facts are shown with "(사실에서)" (from facts).
- In the text the AI reads, only world lines written on the scene are written, like `[사실 f3. 세계선 A판(w8). 시각 …]`. World lines that come from facts are already on the fact rows. A scene in the project JSON has `meta.worlds` (written), `worlds` (the world lines it belongs to) and `worldsFrom` (own, facts, null).
- The guidance adds "if there are two or more versions of the same story, give each version a world line, put common facts in both world lines, and write which version a scene belongs to in the scene's meta.worlds".
- The number of operations stays the same (meta of row.add and row.update accepts worlds). The version is 0.3.1.

## 17. Introduction that explains to the AI (`about`)

This is the introduction field of the plugin description (section 9). The AI reads this text, judges whether this screen fits what the person wants to do, and recommends it. It describes what can be done on this screen, not how to use the screen (`aiGuide`) (rawdev 2026-11-09).

> This is a screen with a fact list and a scene list for a story. Facts are decided things that apply to the whole story (characters, places, events, rules), and scenes are the units in which the story is turned into text. The person and the AI look at the facts and write in text lines what happens in each scene, make the scene's body text (novel prose) as an artifact using those text lines and facts as material, and then the artifact the person picked is adopted as the body text. If time points are written on facts and scenes, they can be listed in reading order and in the order things happened. It fits work where settings are decided first and scenes are written one by one, such as novels, screenplays and serials.

- In 0.2.0, the time sentence before the last sentence is left out. It is added in 0.3.0, where section 16 goes in.
- Examples (`examples`, pairs of what the person wants to do, `ask`, and what is done on this screen, `does`). Three were added to the first example of core 034 section 2 (2026-11-09).
  1. ask "I want to settle the settings of a serial novel and write scenes one by one" / does "write the settings in the fact list, write text lines for each scene, then make the body text as an artifact and adopt it"
  2. ask "There are many characters and places, and I worry I will write text that conflicts with what was decided earlier" / does "keep characters and places as nodes and point to names with marks in the text. Renaming changes the marked places together, and the fact list becomes the standard that applies to the whole story"
  3. ask "I want to finish a novel by picking and polishing drafts the AI wrote" / does "the AI makes the body text of a scene as an artifact several times, only what the person picks is adopted as body text, and then it is edited paragraph by paragraph. An artifact before adopting is not a decided thing"
  4. ask "Time passes over a long span or the story moves between several eras, so the order of events gets confusing" / does "write time points on facts and scenes to list them in reading order and in the order things happened (0.3.0)"
  Item 4 goes in at 0.3.0, where section 16 goes in.
- The text is one paragraph. Operation names and id shapes are not written. That is the job of `aiGuide` and the operation descriptions.
- The introduction goes in `manifest.json`, not in `describe()` in the code (`about`, the runtime environment `requires`, and a few `examples` that pair "what the person wants to do" with "what is done on this screen"). This is because rawdev plans to run a plugin registration site and have the AI look at that site's plugin list and examples to recommend them to people (2026-11-09). The site must build the list by reading only the manifest, without running plugins, and if the core reads the same text and puts it in the guide text, the installed ones and the ones on the site are introduced with the same text. The site itself and how the AI reads the site are not designed yet.
- **The runtime environment is written too** (rawdev 2026-11-09). Before recommending, the AI must know whether the plugin fits this computer and this person, and the registration site must show the same. It goes in `requires` of the manifest.
  - `os`: which operating systems it runs on. A plugin with only a screen and logic is `"any"`, and one that calls programs of a specific operating system lists them (`["windows"]`, `["macos", "linux"]`).
  - `external`: the list of outside tools it uses. An empty list if none. For each one: `name` (tool name), `kind` (whether it is a program installed on this computer, a web service, or a vendor MCP server), `account` (one of no account needed, free sign-up, paid sign-up), `install` (whether the person must install it), and `note` (one sentence on what it is used for). A plugin that uses an outside connection instance (`aic.link` of 032, [link-tools.md](link-tools.md)) writes here which vendor server that connection is.
  - The AI says this along with the recommendation, like "this plugin needs a paid account at X". If the person said they do not use that tool, it does not recommend it.
  - The novel plugin is `os: "any"`, `external: []`. It has only a screen and logic, and artifacts are made by the core's generation tools.

## 18. Scene groups (0.4.0, 2026-11-11)

After that novel was moved into AIC, there were 123 scenes, and a flat list could not show the big flow of the story. rawdev said "the novel needs scenes grouped into categories", and of three shapes (several levels like folders, one level of chapters, tag-style categories) picked several levels like folders. The fact list is not grouped and is filtered by time order and world lines as now (rawdev 2026-11-11).

### 18.1 Shape

- A new record kind `group` is added. Its content is `{ title, parent, order }`, and its prefix is `g`. `parent` is the group this group is in, and null means the top level.
- A `group` field is added to scene rows (`row`, list is scene). It is the group the scene is in, and if absent, the top level. Fact rows do not have it.
- A scene is in only one group. Groups can contain groups, so chapters can sit inside parts.
- Scenes and groups in the same place (the same group, or the top level) are compared together by `order`. So scenes and groups can be mixed in one level.
- **Reading order is the order of reading with the groups unfolded from the top.** Scene numbers follow this order too. With no groups, it is the same order as 0.3.1. Old scenes have no `group` field, so without any change they are all at the top level, and the data version (dataVersion) stays 1.

### 18.2 Operations

| Operation | Input | What it does |
|---|---|---|
| `group.add` | `title`, `items`, `parent`, `after` | Makes a group. If `items` (a list of scene and group ids) is given, puts them into this group in that order |
| `group.update` | `group`, `title` | Renames |
| `group.move` | `group`, `parent`, `after` | Moves a group together with what is inside |
| `group.remove` | `group` | Removes only the group. The scenes and groups inside move up one level to where the group was |
| `row.add`, `row.move` | Also take `group` | Put a scene into that group or move it there |

- Where it goes: if `group` (for a group, `parent`) is given, it goes inside that. If not, it goes where `after` is. `after` must be a scene or group in the same place, otherwise it is refused. If `after` is null, it goes to the very front of that place, and if left out, to the very end.
- If both are left out, it differs by operation. `row.add` places it right after the last scene in reading order (inside the group that scene is in), because when the AI writes the next scene, attaching after the last chapter is natural. `group.add`, if `items` is given, makes the group where the first of them in unfolded order was, because grouping a few scenes in place is common. If `items` is also absent, it goes to the very end of the top level. `row.move` and `group.move` do not know where to move, so they refuse.
- Position references (notices when merging) are kept only when `after` was given. A position decided on its own by leaving it out does not rely on neighboring rows.
- Moving a group into itself or into a group below it, and putting facts into groups, are refused.
- Removing a group does not remove what is inside, so that scenes are not lost by mistake. To remove a scene, remove the scene.

### 18.3 Merging

- The `group` of a scene and the `parent` of a group are hard references (`in_group`). If one side puts a scene into a group the other side removed, it becomes a `ref_deleted` collision when the person confirms, and the person chooses.
- If two sides move two groups into each other at the same time, the core's merge sees them as different records, so it does not see a collision and does not go through the plugin check, and a loop remains. The plugin unfolds the groups in the loop, in id order, at the end of the top level so that the screen and text are always tree shaped, and no scene is lost. Moving a visible group once breaks the loop. Whether merging should call the plugin's check is left to the core.
- A loop within one request is blocked by `validate` with `group_cycle`.

### 18.4 Text the AI reads and the guidance

- In the scene section, a group appears as a title line like `묶음 (g1) "1장 각성": 장면 5개` (group (g1) "Chapter 1 Awakening": 5 scenes), and what is inside is indented by two spaces. With no groups, the text is the same as 0.3.1.
- In a narrowed read, only the groups holding the scenes being read appear.
- The project JSON has `groups` (in unfolded order: `id, title, parent, depth, items, scenes`) and `sceneRoot` (the id order of the top level), and each scene has `group`.
- Added to the guidance: scenes are grouped with groups. To group several scenes, use `items` of `group.add`. To move a scene to another group, give `group` of `row.move`, and to move a group, give `parent` of `group.move`. Removing a group moves its scenes up one level. **If the person did not ask to group, show how you would group first and ask.**

### 18.5 Screen

- In the scene list, a group appears as a head row (▸ name, number of scenes) and starts folded. Pressing the name or ▸ on the head row unfolds it. Folding is screen state, so it is not saved. If there are groups, "Expand all, Collapse all" appears at the head of the list.
- If a group has something the AI changed, a collision, a picked scene, or an edit box, it is shown unfolded even if folded. What the person confirms goes only as far as what the screen drew, so it is not passed on folded (the same as section 7.1).
- Moving is by dragging. Dropping above or below a scene row puts it before or after that scene (inside the group that scene is in). For a group head row, dropping on the top 30% puts it before that group, on the bottom 30% after it (only when folded), and in the middle at the end inside it. Groups are dragged the same way. A group cannot be dropped into itself.
- The tools of a head row are Move up, Move down, + Scene (at the end of this group), + Group (inside this), Rename, and Remove. Remove needs two presses, and the button description says the scenes inside stay. There is a "+ Group" at the head of the list.
- Pages are split by visible rows (head rows and unfolded scenes). If the first scene of a page is inside a group, the name of the group is written small.
- Searching shows only matching scenes without groups, and each scene shows the name of its group ("1부 / 1장", Part 1 / Chapter 1) small.
- Read through unfolds all groups and uses group names as headings. The view in the order things happened lists by time, so it does not use groups and only writes the group name small on scene cards.
- When filtering by world line, groups with no visible scenes are hidden, and the number of scenes on a head row shows as "2 scenes (5 in total)".

### 18.6 Version

- Four operations are added, making 32. The version is 0.4.0. The tests are in `tests/e2e/story-group.test.ts`.

## 19. Simple screen (rawdev 2026-11-24)

While reducing the core screen, rawdev decided for plugin screens too: "keep it concise but show the information that is needed; information that must be seen at a glance must be shown". On the story screen, the fact and scene lists use the whole screen, and fields and tools that do not need to be seen all the time go behind buttons. No features are removed. All of it is screen state, so none is saved.

- The left panel (characters and places, relations, things the AI removed, the change record) starts closed. It opens with the person icon in the tab row, and also opens when a name in the text is picked. While it is closed, if that panel has a collision, characters, places or relations the AI changed, or things the AI removed, a dot appears on the icon, and the button description says what came in.
- When a new collision appears in characters, places or relations, the person must choose, so the left panel opens once. If the person closes it, it does not open again.
- Notices are things the person must deal with, so they are always visible above the list, not in the left panel. The ● on the list tab and the changed mark on each row stay visible too.
- The change record shows only its heading and count, and pressing unfolds it. The same record is also on the core's record screen.
- The right sticker panel opens only when there are stickers or while writing a new memo. [+ Memo] is in the tab row.
- The head of the scene list has only [+ Scene] and [⋯]. The view switch (list, read through), the order switch (reading order, order of events), adopt all from the latest artifact, + Group, and expand all groups are in the [⋯] menu. When the current view is not the list, the name of that view and ✕ are shown next to the title so you always know what you are looking at. "Expand all, + Group at the head of the list" of section 18.5 moved into this menu.
- [World lines] at the head of the fact list is a globe icon. Icons get their names in title and aria-label.
- The note text before confirmation moved into the button description of the changed mark. The search boxes for facts and scenes appear only when there are six or more, as in the character list, and the placeholder text is "Search".
- The screen width limit (1400px) was removed.

## 20. Sending what was picked straight to the AI (0.4.4, rawdev 2026-11-25)

rawdev's instruction: "make the send-to-ai window appear when each plugin selects a specific node or selects a work area". It was put in with the same shape as the box of mind map 0.1.4. At first it was at the bottom, but following "the send to ai window is at the bottom of the screen so it's hard to see. If possible put it at the top" (rawdev, the same day), it is at the top.

- What is picked is one unfolded row (a fact or scene) and one character or place picked in the left panel. If either exists, an input box and [Send] appear at the top center of the screen, and if neither, they disappear. When the box appears, the work content (the tab row and the list) is pushed down by its height so it is not covered. The guide text of the box shows the names of what is picked.
- Pressing Enter (it does not send during Korean character composition) or [Send] sends what is picked and the text through shareSelection. role is change. After sending, the box is cleared. setPick, which only holds a pick, is not used.
- It does not appear while dragging rows, scenes or stickers, in a secondary view, or on a screen where capabilities().conceptSelection is false. Unconfirmed rows of other participants ($ temporary ids) are not sent.
- The shape of the selection is `aic.story/selection-1`: `{ format, rev, records, labels }`. describeSelection of the logic writes, with the current state, the row's name, time, group, row text (up to 12 lines), whether a scene has body text, and the kind and memo of a character, and after that writes removed things as gone.

## 21. Korean screen text (0.4.5, rawdev 2026-11-25)

rawdev decided to put a language choice (English, Korean) on the host screen and have plugin screens follow that language ("put it in", "start", passed on by the core session). The contract is `capabilities().language` in plugin-guide sections 3.7 and 4.4.

- Only the text of the screen (ui/index.html) follows it. It is Korean only when language is "ko", and English for any other value or no value. The English original is the key going through `t('...', { name })`, and Korean is looked up in the KO dictionary in the same file. Text written into tables in advance is marked with `tKey()`, and singular and plural are chosen with `tCount()`. The five texts written directly in the HTML and `<html lang>` are changed once when capabilities is received.
- The Korean reuses the text from before the translation into English in 0.4.3 (deb00e8), and text added after that, such as the AI box at the top, was newly written.
- Kept in English: the manifest, manual, samples, AI guidance, and text made by the logic (the row label "Scene 1", summaries, refusal sentences). Stored default values (the kind "character" of a new character, the name "related" of a new relation) are also work data, so they stay in English. So even on the Korean screen, the new character field is prefilled with "character".
- Tests: tests/e2e/story-lang.test.ts checks that every original given to t() has a dictionary entry, that there are no unused entries, and that the {name} slots are the same. story-rendered draws the screen with "ko" and with other values. The logic and dataVersion stay the same.

## 22. Picking several (0.4.6, rawdev 2026-11-26)

Following the shape rawdev decided, several rows and several names can be picked together and sent to the AI. describeSelection of the logic and shareSelection of the core already accept several records, so only the screen (ui/index.html) changed. The logic, the dataVersion of the manifest, and the core stay the same.

- A plain press works as now. Pressing a folded row unfolds it, and what is picked is that row and the currently picked name. Pressing a name button toggles that name on and off, and what is picked is the unfolded row and the names turned on. A plain press clears what was added and removed before.
- Pressing a row (unfolded or folded) or a name button while holding Ctrl, Cmd or Shift adds it to what is picked, or takes it out if it is already picked. It does not change the unfolded row and does not unfold folded rows. Buttons and edit boxes inside a row do their own job and do not pick. Pressing a text line or paragraph of an unfolded row this way picks that row without opening an edit box. It uses the same keys as the mind map, tree and process log.
- Shift does not pick everything in between at once, because scenes sit inside groups, so the screen order and the list order are not the same.
- Picked rows are shown with a border (--accent), and folded rows stay folded. The unfolded row is also picked, so it gets the same border. Picked names show with on and aria-pressed as now, and text lines, paragraphs and stickers where any of the picked names appear are highlighted. No new buttons or lists are added.
- Esc (outside text input boxes, when no edit box is open, and when no other Esc handling used it first) and pressing an empty place that is not a row, name or button clear what was added and removed and return to the plain press state (the unfolded row and the picked name).
- The guide text of the top AI box lists up to three names, and with four or more, lists the first three and the remaining count ("{list} and {n} more"). When sending, everything picked is sent in the order it was pressed, leaving out temporary ids and things that no longer exist. What is picked stays the same after sending.
- Tests: tests/e2e/story-rendered.test.ts checks that picking two rows and one name with Ctrl sends them in the order pressed, that pressing again takes one out, and that Esc clears them.
- Section 25 (2026-12-06) changed Shift and the plain press. Shift picks everything in between at once, and a plain press picks only the item pressed.

## 23. How the AI reads the screen (0.4.7, rawdev 2026-11-26)

The core left to each plugin's aiGuide what to read each screen with and when (5952746, 032 section 38.1 item 7). On the story screen, characters, places, facts, scenes and body text are all text, and there is nothing separate to learn from the visual shape, so it reads with read_concept only. This plugin does not make svg and does not have readContent. One sentence, "Read this screen with read_concept only...", was added at the very front of aiGuide, and the note to put scene ids in scope when body text is needed or when looking at a few scenes in detail was gathered into that sentence. The same note was written in the read_concept section of the manual. The logic's behavior, dataVersion and the core stay the same.

## 24. Picking body paragraphs (0.5.0, 2026-12-06)

The rule rawdev set on 2026-12-05 is that the buttons a person presses stay simple, while picking is detailed and can take several items. Up to section 22, only rows, characters and places could be picked, and pressing a paragraph with Ctrl picked the row that holds it. So body paragraphs can now be picked one by one and sent to the AI. The screen (ui/index.html) and describeSelection of the logic changed. The core's shareSelection accepts any record of that screen, so it takes paragraph ids as they are. The core and dataVersion stay the same.

- Pressing a paragraph while holding Ctrl, Cmd or Shift adds that paragraph to what is picked, or takes it out if it is already picked. It works the same in the unfolded row of the list view and in Read through. It does not pick the row that holds the paragraph and does not open the edit box. Buttons inside the paragraph (names, drag, remove) do their own job. This replaces "pressing a paragraph this way picks that row" from section 22. Text lines still pick their row as before.
- A plain press works as now. Pressing a paragraph opens the edit box, and what is picked stays the same.
- A picked paragraph is shown with the same border (--accent) as a picked row. Clearing with Esc or by pressing an empty place, and Shift not picking everything in between, are the same as in section 22.
- The guide text of the top AI box names a paragraph by the number of the scene that holds it and its position in the scene, like "Scene 2, paragraph 3" ("Scene 2 의 문단 3" on the Korean screen). It does not use the start of the text, because the text is long, two paragraphs can start with the same words, and inside the guide text it would read as if it were part of the person's words. It is the same text as the name of the place a sticker is attached to.
- When sending, paragraphs go into `aic.story/selection-1` together with rows and names, in the order they were pressed. The paragraph labels in labels are read by the AI, so they are in English ("Scene 2, paragraph 3") whatever the screen language is. Unconfirmed paragraphs of other participants ($ temporary ids) are not sent.
- describeSelection of the logic writes, for each picked paragraph, the scene that holds it (number and title), its position in the scene ("paragraph 2 of 3"), and its current text. The text leaves out marks, as lines do, and is cut at 800 characters. If the paragraph has marks or the text was cut, it says to read that scene with its id in scope before changing it, and the last line says to change it with para.update and the paragraph id. A paragraph removed after that goes into gone like other records, and is written as removed with the label the screen sent.
- Tests: tests/e2e/story-rendered.test.ts picks two paragraphs from different scenes and one row with Ctrl, Cmd and Shift, and checks the order pressed, what is sent, that pressing again takes one out, and that a plain press opens the edit box. tests/e2e/story-selection.test.ts checks, through the core, the description of a paragraph and of a removed paragraph.
- Section 25 (2026-12-06) changed Shift and the plain press. Shift picks the paragraphs in between at once in reading order, and a plain press on a paragraph opens the edit box and picks only that paragraph.

## 25. Picking like a file list (0.5.0, 2026-12-06)

rawdev used the picking of sections 22 and 24 and found that Ctrl, Cmd and Shift all only add one item, so what is picked only grows. rawdev then asked: "shift 기능도 넣어주고, 버튼 없이 그냥 클릭하면 클릭만 선택되는 기능(멀티 풀리게)" (add a Shift feature too, and make a plain click without keys pick only what was clicked, releasing the multiple picks). So picking now works the way you pick files in a file list. Only the screen (ui/index.html) changed. describeSelection of the logic, the shape that is sent (`aic.story/selection-1`), the core and dataVersion stay the same. The version stays 0.5.0, which is not published yet, and this change goes into 0.5.0.

- A plain press picks only the item pressed and releases everything else that was picked. A row unfolds as before, a name opens the left panel, and a paragraph opens the edit box. Pressing a row that is already unfolded also picks only that row, and pressing a text line of that row opens the edit box and picks only that row. A press on a paragraph does not go on to the row that holds it, because the plain press of the row would then pick only the row.
- Pressing a name that is the only pick again does not turn it off, as with a picked file in a file list. Up to section 22, a plain press turned a name on and off. To turn it off, press it with Ctrl or Cmd, or press Esc.
- The unfolded row and what is picked are now separate. Up to section 22, the unfolded row and the one name turned on were always picked. Now the unfolded row is only how the screen looks. [Collapse] does not take it out of what is picked, and a picked row keeps its border while folded.
- A plain press on a row also turns off names that were on. The instruction was "keep names on for highlighting but take them out of what is picked, and turn them off if that is awkward in the code". They are turned off because a name that looks on but is not sent to the AI would make the screen differ from what is sent, and pressing such a name with Ctrl could mean either turning the highlight off or adding it to what is picked. Text lines, paragraphs and stickers where a picked name appears are still highlighted, for as long as the name is picked. [+ Link] starts from the name picked first.
- Ctrl and Cmd add or remove one item, as in sections 22 and 24. They do not unfold a row or open an edit box. The item added becomes the anchor for Shift.
- Shift picks every item of the same kind (rows, names or paragraphs) from the anchor to the item pressed, in the order shown on screen, and includes the anchor. The anchor is the item last picked with a plain press or with Ctrl or Cmd. Shift does not unfold or fold a row and does not open an edit box.
  - Rows follow the list shown now (the fact tab or the scene tab), after the world line filter and search. With groups it is the unfolded order, and scenes inside folded groups are left out. The order runs across pages. In the view in the order of events, the scene rows of unfolded cards are used in the order shown.
  - Paragraphs follow reading order. In Read through, the paragraphs of all shown scenes are joined in order. In the list view, they are the paragraphs of the row that holds the paragraph pressed.
  - Names follow the list in the left panel, even when pressed in the text. It is the list after the left panel's search, and it runs across pages.
  - Another Shift press from the same anchor takes out what the earlier Shift added and puts in the new range. Items picked with Ctrl or Cmd stay, even if they were inside that range. When Ctrl or Cmd moves the anchor, the earlier range stays.
  - If the anchor is of another kind or is no longer in that order (it was removed, it is filtered out, or in the list view it is a paragraph of another row), Shift adds only the item pressed and does not move the anchor. After Esc or pressing an empty place, there is no anchor.
  - Section 22 did not let Shift pick a range because scenes sit inside groups, so the screen order and the list order are not the same. Shift now uses the order shown on screen, not the list order, so that problem does not come up.
- Esc and pressing an empty place clear everything that is picked. In section 22 they went back to the unfolded row and the picked name, but those two are no longer picked by themselves. The unfolded row stays unfolded.
- In the guide text of the top AI box and in what is sent, items picked one by one come in the order pressed, and a Shift range is added at the end in screen order. If the range holds items already picked, they move to their place in the range. What is picked stays the same after sending.
- Tests: tests/e2e/story-rendered.test.ts checks that Shift picks a range of rows in a scene list filtered by search, a range of paragraphs in Read through and in the list view, and a range of names in the order of the left panel; that another Shift from the same anchor replaces the earlier range while Ctrl picks stay; that a plain press leaves only one row, name or paragraph; and that Shift adds only one item when the anchor is of another kind. Where the tests of sections 22 and 24 used Shift to add one item, they now use Ctrl, and the reason is written in the test.
