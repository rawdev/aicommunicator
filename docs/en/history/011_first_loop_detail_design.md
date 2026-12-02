# aicommunicator detailed design: the first loop

> English translation of [the Korean original](../../ko/history/011_first_loop_detail_design.md). The Korean file is the source.

- Written: 2026-11-01
- Author: Claude (Opus 5.5)
- Previous document: [010 Concept screen plugins and the common protocol (design draft)](010_plugin_architecture_draft.md)
- Current decisions: [999 Decision record](999_decisions.md)
- Review order: Codex draft (010), Opus detailed design (this document), Fable verification ([012](012_fable_review_first_loop.md)), discussion among the three AIs ([013](013_review_first_loop_contracts.md) to [016](016_astra_reply_to_014_015.md)), rawdev decision
- On 2026-11-01 this was revised according to the conclusions of 012 (what the three AIs agreed to in the same wording). The reasons for each revision are in the matching section of 012.
- This document is a detailed design written before implementation. It does not replace the confirmed decisions in 999. Field names and function names are the shared vocabulary of the design and may change during implementation.

## 1. What this document covers

010 drew the whole plugin structure. This document decides the first loop within it, in enough detail to actually build it. The first loop is as follows.

- One person and that person's one AI work.
- The concept screen is a single story list (999 section 4).
- The result is text (the body text of a scene).
- The AI connects to AIC over MCP from its own chat window, and the person sees the concept screen in a browser.

The heart of AIC is the concept screen (999 section 1). So this document first decides the story list screen and its data, and decides the core and the protocol only as far as needed to run that screen. Contracts of 010 that the first loop does not need (reading another plugin's data, data version migration, history bundle export, AiAkiv integration) are built later, following the order in section 13. Even though they come later, they are put into the storage structure from the start so that the core does not need to be torn apart at that time.

What changed or was added compared to 010 is as follows.

| 010 | This document |
| --- | --- |
| An operation that stores a scene's condition separately (`scene.setCondition` in section 9.3) | A condition is also written as one line inside the scene row. The scope is decided by which line of which list it sits in (section 5.3) |
| Find collisions by comparing read dependencies (section 8.2) | Find them through the references inside records. References are data that stays in history, so differences are found from nodes, relations and history alone, without plugin code (section 9.2) |
| If both sides change the same record, it is a conflict (section 8.2) | Kept as is, but each line is its own record, so edits to different lines of the same scene do not collide (section 5.2) |
| The "next event" is the next concept change or result generation request (section 8.2) | Up to what the participant who raised the event has seen, the other participant's changes are merged in units of revisions. Also defines when histories are the same or different (section 9) |
| Operations are sent one at a time | Several operations are sent at once and stored as one revision. A target newly created can be pointed to by a temporary name within the same request (section 6.2) |
| Plugin instances are managed separately (section 5) | An instance is also a record in the same id scheme as other records (section 5.1) |
| List of MCP functions | Adds creating work and undo, and defines the contract for input, response and base revision (section 11) |

## 2. Runtime structure

```mermaid
flowchart LR
    Human[Human] --> Browser[Browser: host screen]
    Human --> Chat[AI chat window]
    Chat <--> MCP[MCP connection]
    Browser <--> Core[AIC core program]
    MCP <--> Core
    Core <--> DB[(SQLite)]
    Core <--> Sandbox[Plugin logic runtime]
    Browser --- Frame[Plugin screen iframe]
```

- The AIC core is one program that runs on the person's computer. This program handles the DB, the web server that serves the host screen, and the MCP server together. The "own server" of 999 section 1 runs on the person's computer at first, and later the same program is put on a remote server.
- The language is TypeScript with Node.js. MCP has an official TypeScript SDK, plugin screens are web technology, and plugin logic will also be written in JavaScript, so everything is in one language.
- The DB is a single SQLite file. Writes to one piece of work are handled one at a time. The storage part is kept separate so it can move to a server DB when it widens to several people.
- MCP is provided as an HTTP connection on 127.0.0.1 (Streamable HTTP). For AI chat windows that do not support HTTP connections, a small bridge program that connects over standard input and output is shipped too. Even a local connection has an Origin check and authentication.
- The host screen is a web page served by the core. It talks to the core only with HTTP requests and real time notifications (Server-Sent Events). When a new revision is stored, the open screens are told right away.
- MCP also has notifications sent by the server, but a notification is different from a new run of the AI model. The first implementation does not rely on a chat window feature that turns a notification into a model run. It works by having the AI read the current state and then work. So the AI first reads what changed every time it starts work (section 11). This rule is written in the descriptions of the MCP tools so that the AI follows it.
- Participants are told apart by a participant id that does not change, and an access key is the means of connecting as that participant. Changing or removing a key does not change the participant or the history. When the core starts, it opens an address with the human's key in the browser, and puts the AI key into the MCP settings. A name written in the request body is not trusted (010 section 6.1). One participant is one AI's share (999 section 3). If a different AI tool connects as the same participant, it is the same participant and takes over the remaining overlay. Each revision keeps the participant id and the tool and model name, to show who did it. To have one more AI, make one more participant.

### 2.1 Plugin runtime

- Plugin logic runs from the start inside a JavaScript engine running on WebAssembly (QuickJS). The default story plugin also runs the same way, so that no shortcut different from third party plugins appears (010 section 12).
- Network, files, the current time and random numbers are not put into this engine. Isolation and getting the same result are different conditions, so both are kept. Even without time and random numbers, if state stays in module global variables, the same input gives a different result. So each call runs in a new execution context, and the engine version is pinned. Run time and memory are limited.
- Plugin screens run inside an iframe with the `sandbox` attribute. The sandbox alone does not block all outside communication, so the allowed sandbox items and the resource and communication policy (CSP) are decided together, and the host checks every message the screen sends.

### 2.2 Host connection

A plugin screen does not talk to the host directly. It talks only through one defined "host connection". The host for the first loop is the browser host screen. Later, if MCP Apps, which shows a screen inside the AI chat window, implements the same connection, the plugin screen can be shown in both places without changing it ([reference comparisons](reference_comparisons.md) section 4).

The host connection holds at least the following.

| Function | What it does |
| --- | --- |
| Read concepts | Receive the current concepts and their base revision |
| Send operations | Send a list of operations and the base revision, and receive the response |
| Selection and what the human says | Send what was picked in a result and what the human wrote |
| Change notification | Receive new revisions as notifications, and read again after a disconnect |
| Check supported capabilities | Ask what that host supports |

Participant identification, history, duplicate request prevention and base checks go through the same path in the core whichever host they come from. Chat window features or model runs that exist only in one host are not promised as common required capabilities. Unsupported capabilities are shown on the screen and work through the browser flow. What is shared is the contract the plugin calls, and we do not assume the two hosts have the same display environment.

## 3. Story list screen

### 3.1 What the human sees

The screen has four parts.

| Part | What is shown |
| --- | --- |
| Fact list | What is true in the story world. The human decides the order, and it does not mean time order |
| Scene list | Scenes in the order the story shows them. One scene can have several lines |
| Characters and places | The list of nodes. Name and short description, and relations |
| Memos | Text stuck on the screen like stickers. Holds thoughts not decided yet (999 section 2) |

The example of 007 section 4.1 looks like the following. What is in square brackets is a node, shown as highlighted text on the screen. An underlined scene number is a mark that points to a scene (section 5.3).

```text
사실
  - 열 살 여름, [철수]는 [냇가]에서 혼자 놀았다
  - 스무 살 봄, [철수]는 [서울역]에서 [영희]를 다시 만났다

장면
  1. [서울역] 앞에서 기다리는 [철수]
  2. [영희]가 도착한다
  3. 열 살 여름의 [냇가]
     _장면 1_ 에서 떠올린다

인물과 장소
  철수 (인물)   영희 (인물)   냇가 (장소)   서울역 (장소)
  철수, 영희: 연관 있다
  철수, 냇가: 연관 있다

                         ┌ 메모 ───────────────────┐
                         │ 영희가 늦는 이유를 아직  │  (장면 2 에 붙음)
                         │ 못 정했다               │
                         └─────────────────────────┘
```

(The sample above is Korean screen data. In English: Facts: "At ten, one summer, [Cheolsu] played alone at the [stream]"; "At twenty, one spring, [Cheolsu] met [Younghee] again at [Seoul Station]". Scenes: 1. "[Cheolsu] waiting in front of [Seoul Station]"; 2. "[Younghee] arrives"; 3. "The [stream] in the summer he was ten", with the line "recalled in _scene 1_". Characters and places: Cheolsu (character), Younghee (character), stream (place), Seoul Station (place); "Cheolsu, Younghee: related"; "Cheolsu, stream: related". The memo, attached to scene 2, says "Have not decided yet why Younghee is late".)

- Clicking a node highlights every line and memo where that node appears. Clicking Cheolsu highlights the two fact lines and scene 1.
- When editing a line, a node is put in with square brackets. Typing "[" while writing shows a list of node names, and if the name is not in the list, it asks whether to make a new node. Scenes and facts are pointed to in the same way.
- Scenes are dragged to change their order. Facts can also be dragged to change their order. When a scene moves, the scene marks in text show the new number.
- A relation is made by connecting two nodes in the characters and places part. Its name is a free word (999 section 2), and the first value is "related".
- A memo floats anywhere on the screen, or is attached to a scene row, a fact row or a node. An attached memo sits next to that target and moves with it. It can be dragged to move or attached again to another target.

### 3.2 How changes made by another participant are shown

999 section 3 said that the last state of each history appears on the screen right away, and that the human must be able to notice the differences. In the story list it looks like this.

- Among the AI's changes, those not yet in the common history get a mark and a different color. New lines, edited lines, deleted lines and moved lines are told apart. Clicking an edited line shows the text before the change. Memos are the same.
- When the human does the next operation, the AI changes up to what that screen has drawn go into the common history (section 9.2). At that point the marks disappear. The human saw them and went on to the next thing without saying anything, so they are confirmed (999 section 3). AI changes the screen has not drawn yet stay with their marks.
- For a collision, the two contents are shown side by side on that line, and the mark stays until it is resolved.

## 4. The screen for viewing results

On the other side of the host screen is the result view. The result of the first loop is scene body text.

- For each result, which base and which scenes it was made from is shown at the top (009 section 5). If it was made including AI changes the human has not confirmed yet, that is shown too (section 10.1).
- The body text is shown split by scene. Clicking a part of the body text highlights that scene row in the concept screen.
- When the human drags over a part of the body text to pick it, it becomes that person's "current selection". The selection has a field where the human can write one line. They may write or not. If they write, the words stay exactly as written. The main input is still the chat window (999 section 4). No notification goes to the AI, so even after writing on the screen the human has to call the AI from the chat window.
- A selection does not change concepts. The AI reads the selection and edits the concepts together with what the human said (section 10). Changing the range or the words of a selection makes a new selection.

## 5. Story list data

### 5.1 Kinds of records

From the core's point of view everything is a record (010 section 5). All records use the same id scheme within one piece of work. The core gives ids in sequence within the work, and the prefix is decided by whoever defined the record. Short ids make fewer mistakes when the AI copies them. A deleted id is not used again.

| Kind | Defined by | id shape | Content |
| --- | --- | --- | --- |
| Instance | Core | `p1` | Package id, release version, digest, data version, whether active |
| node | Story plugin | `n1` | Name, kind (character or place, a free word), short description |
| relation | Story plugin | `r1` | ids of two nodes, name (a free word) |
| Fact row | Story plugin | `f1` | Order value |
| Scene row | Story plugin | `s1` | Order value, title (optional) |
| Text line | Story plugin | `l1` | id of the fact row or scene row it belongs to, order value within it, text |
| Memo body | Story plugin | `m1` | Text |
| Memo placement | Story plugin | `mp1` | id of the memo body, the attached target (optional), the base for the position, the position relative to that base |

- Every record except instance records has an owning instance (`p1`). Instance records are owned by the core. They are not changed by plugin operations, only by core requests. Whether to have a core instance (`p0`) or leave the owner field empty is chosen during implementation.
- Plugin packages and their versions are not put into the id scheme. A release and its use inside a piece of work have different lifetimes, so the ids are kept apart, and the package and version are the content of the instance record. Raising the version or disabling it stays in history as a change to the content of that record.
- Fact rows and scene rows are frames on the screen, and the text is in the text lines inside them. A fact row usually has one text line, and a scene row can have several.
- Whether to call a frame a node was left to be decided during design (999 section 2). In this design, frames also get ids so they can be pointed to, picked, and found in collisions (999 section 3). However, no relations are put between frames. "Recalled in scene 1" in scene 3 is not a relation but a text line of scene 3, and scene 1 is pointed to by a frame mark in the text (section 5.3). If work that needs relations between frames comes up, we look at it again then.
- A memo is split into two records, body and placement. Editing the body and moving the memo do not collide with each other. The attached target and the position are in the same placement record. If the human moves a memo from scene 1 and attaches it to scene 2 while the AI moves its position based on scene 1, it is the same record, so it is caught as a collision. If the two were in different records, they would simply merge and the base of the position would no longer match. Each memo has one placement record, and creating and deleting are done for body and placement together in the same revision.

### 5.2 Why lines are split into records, and order values

If all the text were in one scene row, then when the human edits the first line of scene 2 and the AI adds a condition line to the same scene, both would have changed the same record. Two parties changing the same record is a conflict (010 section 8.2), so needless conflicts would be frequent. With separate text lines, the two change different records and do not collide. Only when both edit the same text line is it a conflict.

An order value is a string that can be inserted between the values before and after it. When one scene moves, only the order value of that scene row changes, and the other rows stay as they are. So even if the human and the AI move different scenes, they change different records.

Order values are handled from the start so that they do not overlap.

- The stored order value is exactly the string the plugin produced. Rows are placed in the dictionary order of a sort key that joins "order value, separator character, row id".
- The separator character is the smallest allowed character (space). It may appear inside an order value but never at its end, and it does not appear in ids. Character comparison uses a fixed dictionary order not affected by runtime or locale settings. Spaces in order values are not trimmed or normalized in storage or transfer.
- When `plan` makes a new order value P, it must fall between the sort keys on both sides no matter which allowed new id is appended after it. It must also be possible to insert at the start and the end where one boundary is missing.
- For example, if two rows have the same order value `a0` and their ids are `s5` and `s6`, the sort keys are `a0 s5` and `a0 s6`, and a row inserted between them has the order value `a0 s5V`. Between `a0 s5` and `a0 s50`, whose ids differ in length, goes a value like `a0 s5 V` that holds the separator inside but not at the end. If the separator were larger than the characters of the order value (for example `|`), `a0V|s7` would come before `a0|s5` and the order would be reversed.

So neighboring rows are not edited, `plan` does not need to know the real id of the new row (the temporary name of section 6.2), and the same input gives the same result. A method that can always make such a value is in 016 section 4.3, and how long the keys get with repeated insertion is checked in implementation tests.

### 5.3 Marks in text and scope

The text of text lines and memo bodies is stored as a list that mixes plain text and marks.

```json
{ "id": "l2", "parent": "f2", "order": "a1",
  "text": ["스무 살 봄, ", {"node": "n1"}, "는 ", {"node": "n4"}, "에서 ", {"node": "n3"}, "를 다시 만났다"] }
```

There are two kinds of marks.

- **Node mark.** It points to an id, not a name. When exchanging with the AI it is written like `[철수](n1)`. If the text inside the brackets is the same as the node's current name, the mark text is not stored, so renaming Cheolsu shows the new name in every line. If it differs, as in `[그](n1)` ("he"), it is stored as `{"node": "n1", "text": "그"}` to keep that text. Neither the core nor the plugin decides whether it is an alias or a typo. Meaning is up to the AI and the human (999 section 3).
- **Frame mark.** Scenes and facts are pointed to by id, not by sequence number. When exchanging with the AI they are written like `[장면 1](s1)` ("scene 1") and `[사실](f1)` ("fact"), and stored as `{"row": "s1"}`. A frame mark does not store mark text. The form the screen and the AI read always shows the current sequence number or title, and the text the AI wrote inside the brackets is ignored on reading. Even when a scene moves, the target it points to stays the same.

Which nodes appear in a line is kept by the node marks in the text, and there is no separate list of nodes per line (999 section 2). The list of lines where Cheolsu appears is obtained by reading the text lines. If editing the text changes which characters appear, that change stays in history as the before and after of the text line. This is the answer to the open question "how do we record that Cheolsu appears in this line", and rawdev decided it on 2026-11-01.

Scope is decided by position.

- What is written in a fact row applies to the whole story.
- What is written in a text line of a scene row applies only to that scene. "Here Cheolsu is lying" is added to that scene row as the text line `[철수](n1)는 이 장면에서 거짓말한다` ("[Cheolsu](n1) lies in this scene") (009 section 2).
- Memos have no scope and do not bind results. What is decided goes into facts or scenes, and thoughts not decided yet go into memos.
- So there is no need for a separate operation that stores a condition and a separate scope field, as in 010 section 9.3. The human also sees right away on the screen which scene the condition is in.
- A range condition such as "from scene 2 to 5 Cheolsu limps" is written in a fact row, and the scenes are pointed to by frame marks. It cannot be queried by structure, but it is enough for the first loop. If work that needs range conditions as structure comes up, it is solved by adding a new screen (999 section 4.2).

### 5.4 References

There are two kinds of references inside records (section 9.2 finds collisions with them).

| record | Content references |
| --- | --- |
| Text line | Parent row, node marks and frame marks in the text, owning instance |
| relation | The two nodes, owning instance |
| Fact row, scene row, node | Owning instance. The order value is content |
| Memo body | Node marks and frame marks in the text, owning instance |
| Memo placement | Memo body, attached target, owning instance |

- **Content references** are references contained in the content of a record. The marks in the text, the parent row and the owning instance are the source, and the reference list is a search index of the core that can be rebuilt from them. It is not edited separately. The plugin provides a pure function `extractRefs` that pulls references out of content, and the core calls that function when storing to fill the index. The index is stored together with the change of that revision and the plugin version used for extraction. So even when the plugin code is missing or cannot run, the core finds the differences between two histories and reference collisions from the stored data alone. When the index is rebuilt, the extractor that matches that content version is used. If the matching code is missing, it does not guess with the current version and overwrite. It reports that recovery is needed.
- **Position references** are what an operation used as its base only at the time of the operation. The "previous row" of `row.add`, `row.move` and `line.add` is one. `plan` writes them as `refs` for each change and returns them, and the core stores them in the changes table.

### 5.5 Checks

The story plugin's `validate` looks at the following.

- The records that content references point to exist.
- The two nodes of a relation are different from each other.
- If the mark text of a node mark differs from the node's name, it reports it. It does not block it. The report is given only once, in the revision where that mark appeared or changed.
- When trying to delete a target, it blocks the deletion if anything still points to that target. So the `plan` of a deleting operation edits whatever points to it in the same revision.
  - When a node is deleted, the marks in text lines and memo bodies that point to that node are turned into plain text. If there is mark text, it becomes that text, and if not, it becomes the name at the time of deletion. The relations of that node are deleted together.
  - When a scene row or fact row is deleted, the text lines inside it are deleted together, and frame marks elsewhere are turned into plain text of the sequence number or title at the time of deletion.
  - When an attached target is deleted, the placement records of memos attached to it are edited together. The attachment is cleared, the base of the position is changed to the base for the unattached state, and the old relative position is not read as a value for another base. The new position is decided by the default placement rule in section 5.6.
- All records edited together in this way belong to the "records actually written" of section 9.2. If another participant was editing the same record, it is caught as a collision. A memo newly attached or a mark newly written by another participant after `plan` is found during merging and handled as a collision, and the merge process does not secretly add changes that were not in the record.

### 5.6 Memo position

If screen pixels were stored as they are, a memo would land in the wrong place in a browser with a different window width or in a screen inside the chat window (section 2.2). So a position is stored together with its base.

| Base of position | Origin and unit |
| --- | --- |
| Attached target | The top right corner of the target (a row or node mark) is the origin. The unit is the height of one line of text on the screen. `(1, 0)` is one line height to the right of the target |
| Not attached | The top left of the work area of the concept screen is the origin. The unit is a fraction of the width and height of the work area. `(0.5, 0.5)` is the center |

- The default placement rule is as follows. Newly attached to a target, it is `(1, 0)`. When it changes to the unattached state, it is `(0.95, 0.05)`. Several memos may overlap at the same place, and the human drags them apart.
- Even if the AI does not open the screen, the same `plan` input gives the same placement change. Keeping the previous pixel position as it is when a target is deleted is not promised.
- Position is content. The human and the AI must see the same screen, so it stays in history. Collisions between positions are also handled as in 999 section 3, without exception.

## 6. Story list operations

### 6.1 List of operations

| Operation | Input | What it does |
| --- | --- | --- |
| `node.add` | Name, kind, description | Makes a node |
| `node.update` | node, fields to change | Edits name, kind, description |
| `node.remove` | node | Deletes the node and edits whatever points to it as in section 5.5 |
| `relation.add` | Two nodes, name | Makes a relation |
| `relation.update` | relation, name | Edits the name |
| `relation.remove` | relation | Deletes it |
| `row.add` | List (facts or scenes), previous row, title, text lines | Makes a fact row or scene row |
| `row.move` | Row, previous row | Changes the order |
| `row.update` | Row, title | Edits a scene title |
| `row.remove` | Row | Deletes the row and the text lines inside it, and edits whatever points to it as in section 5.5 |
| `line.add` | Parent row, previous text line, text | Adds a text line |
| `line.update` | Text line, text | Edits the text |
| `line.remove` | Text line | Deletes the text line |
| `memo.add` | Text, attached target, position | Makes the memo body and placement together |
| `memo.update` | Memo, text | Edits the memo's text |
| `memo.attach` | Memo, attached target (optional), position | Attaches to another target or detaches |
| `memo.move` | Memo, position | Moves the position within the same base |
| `memo.remove` | Memo | Deletes the memo body and placement together |

- Everything the human does on the screen is also turned into these operations and stored through the same path (010 section 3). While the human edits a line, the text is only on the screen, and when input is finished it is stored as one `line.update`.
- Moving a memo up into a text line of a fact or scene is sent as two operations, `line.add` and `memo.remove`, in one revision. If the AI moved something decided in the conversation into a memo, it is moved up into a fact or scene in this way.
- Adding or changing an instance is not a plugin operation but a core request (section 11).

### 6.2 Several operations at once

To reflect "They are not meeting for the first time", a fact row has to be made and a text line put inside it. If a new place comes up, a node has to be made too. If these are sent separately, intermediate states are stored, and a failure in between leaves it half reflected. So one request holds several operations, and the core stores them all as one revision or rejects them all (010 section 6.4). Merging also works in units of revisions (section 9.2), so it is one bundle when stored and is never split when merged.

A target newly made within the same request is pointed to by a temporary name that starts with `$`. When the core stores it, it replaces it with the real id and returns that mapping in the response.

```json
{
  "steps": [
    { "op": "node.add", "as": "$마을", "input": { "name": "윗마을", "kind": "장소" } },
    { "op": "row.add", "as": "$사실", "input": { "list": "fact", "after": "f2" } },
    { "op": "line.add", "input": { "parent": "$사실",
        "text": "열두 살 겨울, [철수](n1)와 [영희](n3)는 [윗마을]($마을)에 함께 살았다" } }
  ]
}
```

(In the sample, `$마을` means "$village" and `$사실` means "$fact". The new node is "Upper Village" of kind "place", and the line reads "At twelve, one winter, [Cheolsu](n1) and [Younghee](n3) lived together in [Upper Village]($village)".)

## 7. The form the AI reads

`project` lets the AI read the same state as the screen the human sees (010 section 7). The story list is centered on text, so text without pictures is enough. Screens where layout matters, such as a scene picture plugin, give a picture too.

```text
작업 story-1, 화면 p1 (스토리 목록 0.1.0), 기준 revision h17, 전체를 읽음
(* 는 아직 공통 history 에 반영되지 않은 내 변경)

인물과 장소
- [철수](n1) 인물
- [냇가](n2) 장소
- [영희](n3) 인물
- [서울역](n4) 장소
- (r1) [철수](n1), [영희](n3): 연관 있다
- (r2) [철수](n1), [냇가](n2): 연관 있다

사실
- (f1) l1: 열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다
- (f2) l2: 스무 살 봄, [철수](n1)는 [서울역](n4)에서 [영희](n3)를 다시 만났다
- (f3) l7 *: 열두 살 겨울, [철수](n1)와 [영희](n3)는 같은 마을에 살았다

장면
1. (s1) l3: [서울역](n4) 앞에서 기다리는 [철수](n1)
2. (s2) l4: [영희](n3)가 도착한다
3. (s3) l5: 열 살 여름의 [냇가](n2)
        l6: [장면 1](s1) 에서 떠올린다

메모
- (m1) 장면 [장면 2](s2) 에 붙음: [영희](n3)가 늦는 이유를 아직 못 정했다

아직 공통 history 에 반영되지 않은 내 변경
- f3, l7 을 더함 (h16)
- 장면 하나를 지움: (s4) "[철수](n1)가 혼자 돌아간다" (h16)

다른 참여자의 변경 가운데 아직 공통 history 에 들어가지 않은 것: 없음
알림: 없음
부딪혀 사람이 골라야 하는 것: 없음
지금 선택: 없음
```

(The sample above is the Korean output of the story list. Its header says: work story-1, screen p1 (story list 0.1.0), base revision h17, read in full, and `*` marks my changes not yet reflected in the common history. Then come the sections characters and places, facts, scenes and memos, with the same story as section 3.1 plus a new fact f3 "At twelve, one winter, Cheolsu and Younghee lived in the same village". At the end: my changes not yet in the common history (added f3 and l7 in h16, deleted one scene s4 "Cheolsu goes back alone" in h16), other participants' changes not yet in the common history: none, notices: none, collisions the human must choose: none, current selection: none.)

- The scope read and the base revision are written at the very top. If only one scene is read, it says something like "read scene s2, the nodes and relations that appear in s2, all facts, and the memos attached to s2". Facts apply to the whole story, so they are given even when one scene is read (010 section 7). Delivering, however, is different from understanding.
- Even when reading a narrowed scope, the list of "other participants' changes" is gathered from the whole work. That way the revision of that read can be used as the base of the next operation (section 11.2).
- My changes not yet reflected in the common history are shown by `*` next to the line and by the list at the end. Deleted lines are not on the screen, so they are only in the list at the end. Moved lines and instance changes are in the list too. An AI in a new session also learns about the changes the previous session left through this.
- Memos are shown separately in the "memos" section, together with what they are attached to. Whether the AI refers to memos when writing text is the AI's judgment.
- Everything visible to the human is here. Scenes folded on the screen are not left out either. There is no hidden content that only the AI reads.
- The same content can also be received as JSON. The text above is better for the AI to read, and JSON is better for a program to check.

## 8. Core storage structure

| Table | What it holds |
| --- | --- |
| documents | Work id, title, created time |
| participants | Participant id, whether human or AI, display name |
| access_keys | Hash of the key, participant, created time, whether revoked |
| branches | History id, work, participant (empty for the common history), the point it split from, end point, last revision reflected into the common history |
| revisions | Revision id, work, history, parents, participant, connected tool, request id, cause (operation, what the human said with its source and time, selection id), created time |
| changes | Revision, record id, owning instance, content before, content after, position references |
| ref_index | Revision, record id, id of the record pointed to, kind of reference, plugin version used for extraction |
| merges | Merge revision, the participant revisions put into the common history, whether each was put in with its original content or handled by reconciliation |
| records | The end state of the common history. Record id, owning instance, content, version. Instance records are here too |
| overlays | Records where the state a participant sees differs from the common end state. History, record id, content (empty if deleted) |
| conflicts | Conflict id, record id, histories, revisions and content of both sides, the revision that resolved it |
| requests | Work, participant, request id, hash of the request content, response, base revision used for merging |
| generations | Generation id, base (two revisions, the common end and the requester's end), whether unconfirmed changes are included, scope, state (in progress, done, failed, cancelled) |
| artifacts | Result id, medium, content digest, generation id, scope, concept mapping |
| blobs | Digest and content |
| selections | Selection id, participant, result, position information, linked targets, what the human said, created time, whether it is the current selection |

- Current content is the result of following history (999 section 3). records and overlays are end states kept so that history does not have to be followed from the beginning every time, and they can be rebuilt at any time from changes and merges.
- The parents of a stored participant revision stay as they were at the time of the split. They are not rewritten to the new common end. This is because history is not overwritten (999 section 3). The parent revision shows where it came from, and the reflection record in merges shows what was adopted.
- A participant's overlay is made by laying the revisions after "the last revision reflected into the common history" in that participant's history, in order, on top of the current common end state. The unit of merging is the revision (section 9.2), so an overlay is always the tail of the participant's history.
- Past views and the base of a result are restored by fixing two revisions, the common end at that time and the participant's end at that time. Once the common end is fixed, which participant revisions up to then were reflected with their original content and which were handled by reconciliation comes from merges, so two values are enough. When restoring a past state, it is read with the plugin version written in the instance record of that time (012 section 3.2).
- The rebuild test checks that the rebuilt end state is the same as records and overlays even after passing merge revisions and reconciliation revisions.
- When resent with the same request id, the response kept in requests is returned. If different content comes with the same request id, it is rejected (010 section 6.1).

## 9. Separate histories and merging

### 9.1 Where changes pile up

- The human's changes pile up in the human's history, and the AI's changes pile up in the AI's history (999 section 3). One's own changes are never put into the common history by one's own request.
- The screen shows the common end state and the human's overlay, and the AI's overlay is shown with marks as in section 3.2.
- The state the AI reads is the common end state and the AI's overlay, and the human's overlay comes along written separately as in section 7.

### 9.2 The next event

999 section 3 said that if the AI's history and the human's history differ, they are merged before the next event happens. In this design, an event is a request that can merge another participant's changes.

- A request that changes concepts (`apply_operation`). Operations the human does on the screen are included.
- A request that starts making a result (`begin_generation`).
- A request that goes back to a past state (`restore`).
- A request that adds an instance to the work or changes an instance.

Reading and selecting are not events. This is because they do not change concepts.

When participant X sends an event with base revision b, the core handles the following as one storage operation. Checks and storage are handled one at a time per piece of work, and if it is rejected at any step, nothing is stored. A rejected request never moves the common state forward.

1. **Resend check.** If the same request id is in requests, the original response is returned and that is the end. This check comes before the base check below. Otherwise a retry after the storage succeeded but only the response was lost would look like a rejection.
2. **Base check.** b cannot be earlier than the end of X's history, and it cannot be earlier than the base X used for merging in an earlier successful request either. If it is earlier, it is rejected with `STALE_BASE`. Both come from branches and requests, so this is not a new judgment state. Looking only at one's own end cannot block some cases. One case is when `begin_generation` put the human's changes into the common history but the AI itself had no changes so its own end stayed the same, and then a request with an old base comes (016 section 3.1). Even if two tools connect as the same AI share and send requests from the same base, the one stored first moves the end forward, so the later one is rejected by this check and reads again. There is no state that limits writing sessions to one.
3. **Merge.** For each participant Y other than X, Y's revisions up to b are tried in order for the common history. Those after b have not been seen by X yet, so they stay in Y's overlay. When putting one revision in, the following is checked.
   - If that revision, and a change that came into the common history after that revision was made or X's overlay, changed the same record to different content, it is a collision. If they changed it to the same content, there is no collision.
   - If a record that revision points to by content reference was deleted in the common history or X's overlay, or the reverse, it is a collision. An example is when the human deleted Cheolsu but the AI added a text line in which Cheolsu appears. The referenced target disappears in the merged candidate, so it is caught by the core's existence check (010 section 5).
   - If a record used as a position reference was deleted or moved, it is not a collision but a notice. If the human deleted scene 2 and the AI put a new scene after scene 2, the new scene stays between its neighbors thanks to its order value. The next time the AI reads, it receives "s2, which was used as the base, was deleted", and the AI judges whether the meaning went wrong.
   - If a record pointed to by content reference was not deleted and only its content changed, it is not a collision. Renaming Cheolsu and adding a line where Cheolsu appears live together.
   - It stops at the first revision that collides. That revision and everything after it stay in Y's overlay, and the collision is written in conflicts. One revision goes in whole or stays whole. We accept that one collision also blocks independent changes after it. A method that works out dependencies and puts in only the independent later revisions merges wrongly and silently when its judgment is wrong, so it is not used in the first loop.
   - The revisions put in go into the common history as one merge revision. The parents of that revision are the common end point and the last revision of Y that was put in, and the revisions put in are written in merges. The human did not say anything, so they are confirmed (999 section 3).
4. **Compute the operation.** `plan` runs on the common end state after merging plus X's overlay. Changes after base b are handled in five kinds (013 section 2.2.1).
   - If a record this request actually writes changed after b, it is rejected with `STALE_BASE`. The records actually written include every record that changes even though it is not written in the request, such as the text lines that `row.remove` deletes together, and the marks and memo placements that the deletions of section 5.5 edit together.
   - If a content reference target was deleted, it is rejected.
   - If the reference target exists and only its content changed, validity is checked and it passes, and that change is put in the notices of the response.
   - If the position base does not exist in that state, it is rejected. If the position base was moved, it is a notice.
   - If a precondition for running, such as the plugin version or active state, changed, it is checked separately. If the instance's version changed, it is rejected and the new contract has to be read.
   - This computation assumes one human and one AI, that each participant's base never goes backward, and that requests are handled in order. Under these assumptions, other participants' changes after b are not in the common history, so no device is needed to keep the position of the base state separately. When participants increase, these assumptions are looked at again.
5. **Store.** The candidate state is checked with `validate`, and X's change is stored as a revision in X's history. The response and the base b used for merging are kept in requests.
6. **Respond.** It returns the stored revision, what was merged, notices and collisions (section 11).

A request that changes the version of an instance has one more condition on top of the above. No participant may have changes not yet reflected in the common history, or unresolved collisions, on that instance record itself or on records owned by that instance. If any remain, it is rejected with a message to merge or resolve them first. Checking the condition and changing the version are one storage operation. So changes computed with the old version are never laid on top of the new version. Having no unreflected changes does not mean the data fits the new version, and version changes that need data conversion are supported after `migrate` is ready (section 12.1).

So what the AI changed stays on the screen with marks until the human does the next operation on the screen that drew it. During that time the human sees what the AI changed. If they do not like it, they say so in the chat window and the AI fixes it. The AI can also undo its own changes that are not yet in the common history. That is also kept in history.

While the human does not step in, the AI keeps working in its own history (999 section 3). The state the AI sees is the common end state plus its own overlay, so the work is not blocked and there is nothing to merge. If the human does not step in until the work is finished, it just goes on. Merging happens all at once, up to that base, when the human steps in.

### 9.3 When histories are the same or different

This design's answer to the open question "how do we decide whether histories are the same or different" is as follows.

- A participant history being the same as the common history means every record of the state that participant sees has the same content as the common end state. Even if the revisions passed through differ, they are the same if the end states are the same.
- Different means there is at least one record whose content differs. What remains in overlays is that list.
- If they are the same, there is nothing to merge, so it just moves on. If they differ, they are merged as in section 9.2.
- The core does this comparison and the collision finding of section 9.2 using only the stored record content and the reference index. It does not run plugin code again. This is "a way to notice that the two differ from the combination of nodes, relations and history alone" that rawdev wanted. What is noticed is reported to the AI.

Merging also looks at end values. If a participant's remaining revisions changed a record and changed it back, that participant changed nothing, and if the end value is the same as the other side's, there is no collision (026 section 2.6).

Whether the content of records is the same is compared by the core using JSON written in a fixed order. Things with the same meaning but different text (two text lines that say the same thing differently) are not treated as the same by the core. The AI reads such things and explains them (999 section 3).

### 9.4 How to resolve collisions

- When a collision happens, the AI receives it the next time it reads, and must point it out to the human (999 section 3).
- When the human says "use mine" or "combine the two and write it like this", the AI sends `apply_operation` with that content and states which collision it resolves. If the human clicks one of the two contents on the screen to pick it, it becomes the same request.
- The core applies this reconciliation only when both sides' revisions are exactly as the human reviewed them. If a new change happened while the human was choosing, it is rejected and the human is asked to look again. Whether it is as reviewed is judged by the base revision. Even if the collided record was changed again after that, reading shows the current value, so a base that contains that value passes (026 section 2.1).
- The reconciliation goes into the common history as a revision. At that time, all the original revisions handled by that reconciliation (the revisions on both sides that collided) are written in merges as "handled by reconciliation". The original history is not edited. Changes in the same revision other than the collided record are not left out of the reconciliation result either. The reconciliation result either puts those changes in as they are, or clearly states that it does not put them in.
- There are two kinds of reconciliation: resolving by writing content with operations (without operations, exactly as the requester sees it), and picking one side whole with `take`. `take` withdraws, whole, the revisions on the unpicked side that touched the collided record. The revision was made the unit so that what the plugin edited together also comes back together, and the withdrawn revisions are written in `withdrawn` of the response (026 sections 2.2 and 2.5).
- After reconciliation, the remaining revisions are compared right away with the new common history, and those that do not fit are written as collisions in that response (026 section 2.3).
- After that, the next merge looks again starting from the revision after the handled revisions. If only the reconciliation revision were added at the end, the next merge would stop again at the place that collided first.
- The human does not give a separate merge command (999 section 3). The AI writes the collision in its request so that the core knows which difference to sort out.
- There are two things the AI can resolve without asking the human (999 section 3). One is the AI withdrawing its own change to match the human's side, and the other is leaving the human's change as it is and keeping its own change alongside. In these cases the AI says in its answer what it did, and a mark also stays on the screen. A collision that would throw away even part of the human's change is not confirmed until the human chooses. For each collision written in the reconciliation request, the core checks whether the after value of the fields changed by the human side's revision (or the fact that the record was deleted, if it was deleted) is in the reconciliation result as it is. If it is not, and the cause of the request has no human choice (the human's own request, or the human's choice copied by the AI, `chosen_by_human`), it is rejected. `human_words`, which copies the words that caused the change, does not count as a choice (999 section 3). Because it looks at fields, a reconciliation that keeps both when the human edited the name and the AI edited the description passes this check. Withdrawing one's own change and keeping both pass this check, and changing or throwing away the human's change passes only with the human's choice (012 section 2.3).
- The rules of this section decide where the core starts again after an allowed reconciliation happens.

### 9.5 Undo

- "Put it back the way it was earlier" is a new revision that writes again the content of a past revision. It does not delete history (999 section 3).
- `restore` has the revision to go back to and the base revision separately. The base revision goes through the same base check as other events.
- An undo by the AI goes through the same field level check as section 9.4. If it would change the value of a field the human last changed in the common history, it passes only with `chosen_by_human` (999 section 3).
- At first, only returning the whole work or chosen records to the content of a past revision is supported. A function that removes only one particular revision comes later (010 section 8.2).

## 10. Round trip of text results

### 10.1 Making

1. The AI calls `begin_generation`. The scope is scene rows, and it carries a base revision. This request is an event, so the human's changes up to the base are merged first as in section 9.2. The AI's own overlay is not merged.
2. The core fixes the base of the result as two revisions, the common end and the AI's end. The base of the result is not the common end but the state the AI sees (the common end plus the AI's overlay), and if the AI's overlay is not empty, it writes "includes changes the human has not confirmed yet". Then it returns the result of the story plugin's `prepareGeneration`. Inside are the concepts of the scope (the form of section 7 without memos) and the format for writing the body text. The format is that each scene starts with a mark like `<<s2>>`.
3. The AI writes the body text. The AI makes the text itself.
4. The AI puts the body text into `finish_generation`. The core reads the marks to make the mapping of which text came from which scene, and stores the body text without the marks as the result. If a scene in the scope is missing from the body text, it writes that fact in the response. If there is an unknown mark, it is rejected.
5. The result appears on the host screen.

Even if the concepts change during generation, the base of the result stays as first fixed (010 section 9.1). Memos do not bind results, so `prepareGeneration` does not include memos.

### 10.2 Picking and editing

1. The human picks a part of the body text and, if they want, writes one line in the selection field. The host stores the selection. The position information is in `text-range/1` format and holds the start and end positions together with the picked text itself. The picked text is included so that the position can be found and corrected when it is wrong.
2. The core looks at the mapping, finds which scene that part came from, and links it to the selection. That scene row is highlighted in the concept screen.
3. The human says in the chat window "Here Cheolsu is lying." If they wrote it in the selection field, just calling the AI in the chat window is enough.
4. The AI reads the current selection with `read_selection`. It receives the picked text, what the human wrote, the linked scene, the concepts of that scene, and the candidates the plugin's `interpretSelection` found (nodes with the same names as those in the picked text).
5. The AI sends an operation that adds `[철수](n1)는 이 장면에서 거짓말한다` ("[Cheolsu](n1) lies in this scene") to scene s2. It sends the selection id as the cause of the request too. If the selection has the human's words, it passes only the selection id and does not copy them. Words said only in the chat window are copied by the AI. History keeps together which part of which result was picked, what the human said, and how the concepts changed (009 section 5).
6. The AI makes scene s2 again. In the new result too, the same scene is found by the scene mark. The position in the old result is not used (009 section 2).

The human's words are kept with their source and time. The sources are "words the human wrote on the screen" and "words the AI copied from the conversation". If the two differ, both are kept, and there is no rule that one takes priority. Even if the words on the screen are the original, they may not be the latest instruction. The human could write "lower the arm" on the screen and then correct it in the chat window with "leave it as it is". The AI reads and judges correction or withdrawal relations, does not decide by time alone, and asks the human if it does not know.

Changing the words or range of a selection gives a new selection id. The selection and words that history pointed to do not change.

AIC cannot hear the words in the chat window directly. So words said only in the chat window rely on the AI copying them honestly. The most important words in a result round trip can be kept in their original form through the selection field.

## 11. MCP tools

### 11.1 List of tools

| Tool | Input | What it returns |
| --- | --- | --- |
| `list_documents` | None | Accessible work and plugins |
| `create_document` | Title, first plugin | Work id, first revision |
| `describe_document` | Work | Plugin instances, input structure and examples for each operation, how to write marks in text |
| `read_concept` | Work, scope (whole if absent), form (text or JSON) | The concepts of section 7, base revision, my changes not yet reflected, other participants' changes, notices, collisions, current selection |
| `read_changes` | Work, last revision read | New changes since then with a summary, my changes remaining from before, new collisions, new selections |
| `read_selection` | Work | The human's current selection, what the human wrote, related concepts, base revision (section 11.2) |
| `apply_operation` | Work, request id, base revision, instance, list of operations, selection id, the human's words as copied, collisions it resolves, the side it picks (`take`), the human's choice | Stored revision, mapping of temporary names, summary of what changed, what was merged, notices, collisions |
| `restore` | Work, request id, base revision, revision to go back to, list of records (whole if absent), the human's choice | Stored revision, what was merged |
| `begin_generation` | Work, request id, base revision, scope, medium | Generation id, base of the result, whether unconfirmed changes are included, concepts and format needed for generation, base revision (section 11.2) |
| `finish_generation` | Generation id, body text | Result id, scene mapping, missing scenes |
| `read_history` | Work, revision or record | The state at that time, what changed, the cause |

- The tool description says "Call `read_changes` first when you start work." This is to prevent the AI from working without knowing what the human changed on the screen.
- The tool description says "When sending operations one after another, use the revision of the previous response as the next base."
- The tool description says "Other participants' changes written in the response are not in your state yet. If you send the next request with the revision of that response as the base, they go into the common history and into your state. The human does not need to do anything." This is because in stage 0 the AI did not know when merging happens and asked the human to choose (021 section 5.2).
- `read_changes` returns new changes since the last read and my changes remaining from before, separately. This is to prevent a new session from repeating the previous session's changes as new requests.
- Even when a new screen plugin is added, the MCP tools do not increase. The AI finds the operations with `describe_document` and sends them with `apply_operation` (010 section 10).
- Requests that add or change an instance follow the same base contract. In the first loop, one story instance is created when the work is made, so there is no separate tool.
- An `apply_operation` with no operations is rejected with `INVALID_INPUT`. There is no request that only merges without making its own revision.
- `open_surface` of 010 section 10 is added with the second plugin, and `export_history_bundle` when history bundles are made (section 13).

### 11.2 The base revision contract

A base revision is one value. This value points to a consistent state returned to a particular participant, and from that value the core must be able to rebuild the common end at the time, the requester's end, and the range of the other side's changes delivered with it. The state and the change list are read as of the same moment. A revision number received in the response to one's own write is not proof that one actually received the other side's changes in the meantime, so the responses that can be used as a base are fixed by contract.

The value of the base revision a response returns is a value that includes all the other side's changes that response delivered, that is, the last revision of the work at that time. If a delivered change of the other side were after that value, a change the AI already received would not be merged in the next request (021 section 5.3).

- Responses that can be used as a base are `read_concept` without a narrowed scope, the responses of `apply_operation`, `begin_generation` and `read_selection` that keep the same contract, and the state at the time the host screen redrew everything. The condition is the same: the whole list of the other side's changes comes with it.
- A `read_concept` with a narrowed scope can also be used as a base if it returns the whole list of changes made by other participants since the requester's previous base. The list is gathered from the whole work regardless of scope, and instead of listing only ids, it lets one check the content of what was added, edited and deleted, and collisions.
- If the list was cut off or its continuity with the previous base cannot be confirmed, it is not used as a base. In that case the core returns all the remaining changes of the other side.
- Even if a new notification arrives while the human is editing text, the base of that edit does not change. The revision of the state the edit started from is attached to the operation. When the host screen receives a notification, it reads everything again and uses that revision as the base of the next operation.

### 11.3 Example responses

A response, whether success or failure, holds a one line summary that can be told to the human. A failure is not summarized as if it were a success (010 section 6.1). The ids of newly made records are all returned, including those without temporary names. That way the AI can edit those records later (021 section 5.1).

```json
{
  "ok": true,
  "revision": "h18",
  "ids": { "$마을": "n5", "$사실": "f3" },
  "created": ["n5", "f3", "l7"],
  "summary": "사실 f3 을 더했다: 열두 살 겨울, 철수와 영희는 윗마을에 함께 살았다. 장소 윗마을(n5)을 만들었다.",
  "merged": { "revision": "h17", "from": "사람", "revisions": ["h15"], "records": ["l4"] },
  "others_pending": [],
  "notices": [ { "kind": "position_moved", "record": "f2", "by": "사람" } ],
  "conflicts": []
}
```

(The summary reads "Added fact f3: At twelve, one winter, Cheolsu and Younghee lived together in Upper Village. Made the place Upper Village (n5)." `사람` means "human".)

An example of a rejection follows. A rejection does not change the common state.

```json
{
  "ok": false,
  "error": "STALE_BASE",
  "reason": "base_regressed",
  "summary": "기준 h12 가 앞선 요청에서 합치기에 쓴 기준 h14 보다 앞선다. 다시 읽고 보내야 한다.",
  "latest": "h16"
}
```

(The summary reads "Base h12 is earlier than base h14, which an earlier request used for merging. Read again and send.")

## 12. First scope of the plugin contract

### 12.1 Functions made first

| Function | In the first loop |
| --- | --- |
| `describe` | Made |
| `initialize` | Made. It makes an empty story list |
| `validate` | Made (section 5.5) |
| `project` | Made (section 7) |
| `plan` | Made (section 6) |
| `extractRefs` | Made. A pure function that pulls content references out of content (section 5.4) |
| `resolveTarget` | Made. Used for screen highlighting and linking selections |
| `prepareGeneration` | Made (section 10.1) |
| `locateInArtifact` | Made. Finds positions by scene marks |
| `interpretSelection` | Made. Offers nodes with the same name as candidates |
| `readInterface` | Made with the second plugin |
| `migrate` | Made when the data version is raised for the first time |

### 12.2 The state plan runs on

`plan` runs on the state of step 4 of section 9.2, that is, the common end state after merging the changes of participants other than the requester up to the base revision, plus the requester's overlay. If the position base does not exist in that state, the request is rejected.

`plan` does not report what it read. This is because collisions are found through references, not through what was read (section 9.2). Even if the human adds one scene and the AI adds another scene, they do not collide just because the AI's `plan` read the scene list to compute the order value. A dependency linked only by meaning (the AI read the text of scene 2 and wrote the text of scene 3, but the human changed the text of scene 2) is read and explained by the AI as in 999 section 3.

`plan` returns position references as `refs` together with the changes. It does not return content references. The core pulls them out of the content with `extractRefs` when storing.

### 12.3 What plan returns

```json
{
  "changes": [
    { "id": "$사실", "type": "row", "after": { "list": "fact", "order": "a0V" },
      "refs": { "after": "f2" } },
    { "id": "$l", "type": "line", "after": { "parent": "$사실", "order": "a0", "text": ["..."] } }
  ],
  "summary": "사실 f2 뒤에 사실 줄 하나를 더했다"
}
```

(`$사실` means "$fact", and the summary reads "Added one fact row after fact f2".)

The plugin does not write to the DB directly. The core checks and stores this change (010 section 6.4).

## 13. Build order

| Stage | What it does | When it counts as done |
| --- | --- | --- |
| 0 | Communication experiment without code (999 section 5). The AI is given concepts written in the form of section 7 and the operation list of section 6, and the human runs one loop by hand while looking at the same content as a screen picture. The human applies the operations the AI produces by hand | The criteria of section 13.1 are written down and checked. If the form or the operations fall short, they are fixed |
| 1 | Core, SQLite, story plugin logic, MCP. The screen is read only | The AI alone runs the loop of stage 0 with real tools, and the human watches the changes on the screen |
| 2 | Editing on the story list screen, memos, showing other participants' changes, merging and collisions | The human and the AI edit together, and when both edit the same text line a collision appears and the human chooses. The cases of section 13.2 pass |
| 3 | Round trip of text results | The flow of section 10 runs. The experiment of 009 section 6 is run, changed to a story |
| 4 | Conformance test set | The items of 010 section 13.2 that apply to the first loop, and sections 13.2 and 13.3, pass |
| 5 | Second plugin (a small scene picture), `open_surface`, `readInterface`, requests that change several instances | 010 section 13.3 passes |
| 6 | Export and import of history bundles | 010 section 8.4. The same end state is made from an imported bundle |
| 7 | Experiment with a small plugin made by another developer | It is installed and used without changing the core. After that, the first stable version of the protocol is decided |

After stage 2, a small test shows a read only story list inside the AI chat window with MCP Apps. This checks whether the host connection of section 2.2 works for both hosts. MCP Apps is not part of the first loop, and its formal adoption comes after the conformance tests of stage 4 (999 section 4.1).

The source is made public after stage 1 runs, and at that time the plugin contract is marked as an experimental version. Promising the contract as a stable version comes after stage 4 (999 section 4.2). The license of the core, the host screen, the SDK and the default story plugin is Apache-2.0, and examples and documents are CC BY.

Stage 0 is the most important. Whether the form of section 7 and the operations of section 6 are enough for the AI has only been run in our heads (999 section 2). What is built from stage 1 on is the form and operations as fixed in stage 0.

### 13.1 Criteria for stage 0

- **New session test.** When an AI in a new session reads only the concept screen and makes a result, we check whether what was decided in the previous session is kept (the same test as item 6 of 009 section 6). What is not kept is split into four kinds. Different kinds mean different places to fix (screen, reading format, generation process).

  | Where it was checked | Kind of failure |
  | --- | --- |
  | Decided in the conversation but not in the concept state | Omission in reflecting to concepts |
  | In the concept state but not in the AI reading | Omission in delivery |
  | The AI read it but interpreted it differently | Difference in interpretation |
  | The result does not follow a condition that was understood | Generation failure |

  For each condition, the original instruction, the place it stayed in the concepts, the text delivered to the AI and the result are matched on one line, and we also check whether the same failure repeats after correction.
- **Decisions moved into memos.** Something decided in the conversation to apply to the result that was left only in a memo, without being reflected in facts or scenes, is written down separately as one kind of omission in reflecting to concepts. Putting a thought not decided yet into a memo is not an omission.
- **What the AI added.** Cases where the AI added to the screen something the human did not say are split into three. Those that collide with existing decisions, those that widen the scope, and those the AI proposed or took on and filled in. The third is not an error. It is what "if the AI changes it and the human says nothing, it is confirmed" of 999 section 3 allows. Putting in one range condition such as "from scene 2 to 5 Cheolsu limps" reveals widening.
- **Comparing what the AI says with the screen.** Things the AI said it "moved" but that are not on the screen are written down separately. This tests "a failed change is not reported as done" of 010 section 7.
- We write down what kinds of words cause omissions and widening. That is the basis for fixing the reading form of section 7 or the operations of section 6.

### 13.2 Cases to check in stages 2 and 4

| Case | What to check |
| --- | --- |
| Receiving a larger revision number for one's own change before receiving the other side's change | The other side's change not yet seen does not go into the common history |
| An old base request comes after `begin_generation` put the other side's deletion into the common history | It is rejected because the base went backward, even though there was no concept change of one's own |
| `plan` fails after the merge candidate was made | The failed request alone does not move the common end or the base forward |
| Only one of the two changes in one revision collides | The whole revision stays, and after resolving, merging starts again from the next revision. The rebuild does not lose or undo changes |
| A narrowed read and the full list of the other side's changes | They point to the same moment and can be used as the new base |
| The response is lost after storage and the request is sent again | The original storage result is returned instead of a base error |
| The common state changes after a result was made with the AI's overlay | The state at generation time is restored exactly with two revisions |
| An old insert request comes when the previous row has been deleted | Rejected if the deletion is within the base, reported during merging if the deletion is after the base |
| Same order value, a prefix of an id, a new value that is a prefix of the right key | The sort key with the id appended always falls between its two neighbors |
| Words written in a selection, then corrected in the conversation | The original on the screen does not override the later instruction |
| Storing `[그](n1)`, reading again and renaming | Both the text at that position and the target id remain |
| Moving a memo while its text is being edited | Changes to different records, so both remain |
| Moving based on A while the memo is being reattached from A to B | Caught as a collision on the same placement record |
| Deleting an attached target | Clearing the attachment of the placement, changing the base, and changing the marks in the body are one revision |
| Making and deleting a memo | Body and placement appear together and disappear together, so no unpaired record is left |

### 13.3 Technical conditions to check in stage 4

- If plugin logic runs in a new execution context for each call, even a plugin that leaves state in module global variables gives the same result for the same input. The engine version is pinned.
- The order of object keys and the results of decimal arithmetic are the same on every run. When the core compares content, it writes JSON in a fixed order (section 9.3).
- The plugin screen's iframe cannot connect to places not allowed, and the host does not accept messages it has not checked.
- The MCP connection on 127.0.0.1 does not open without an Origin check and authentication.

## 14. What to look at in implementation tests

The three AIs agreed on the conclusions, but these are things we only know by actually running it.

- Does the merging of section 9.2 interrupt real conversation too much? How often does one collision block independent changes after it?
- Do notices about position references help the AI, or are they just annoying and unread?
- How long do order values get with repeated insertion (section 5.2)?
- Are the end states of section 8 (records, overlays) always the same as those rebuilt from history?
- Are there cases where deciding the scope by line position, as in section 5.3, falls short?
- Does the human actually use the selection field of section 10.2?

## 15. What has been decided

- **Node marks in text.** Node ids are marked inside the text of lines, and there is no separate list of nodes per line (999 section 2, rawdev 2026-11-01).
- **Memos.** There are memos on the story screen, and memos belong to the story plugin (999 section 2, rawdev 2026-11-01).
- **Collisions the AI can resolve without asking.** The AI withdrawing its own change, and leaving the human's change as it is while keeping its own change alongside. A collision that would throw away even part of the human's change is not confirmed until the human chooses (999 section 3, rawdev 2026-11-01). Section 9.4 follows this.
- **Participants.** One participant is one AI's share. If a different AI tool connects as the same participant, it is the same participant (999 section 3, rawdev 2026-11-01). Section 2 follows this.
- **Technology.** The combination of section 2, and the conditions of section 13.3 are verified in stage 4 (999 section 4.1, rawdev 2026-11-01).
- **MCP Apps.** Not part of the first loop, but built so it can move over through the host connection. A small test after stage 2, and formal adoption after stage 4 (999 section 4.1, rawdev 2026-11-01).
- **When a screen has no way to represent something.** It is solved by adding a new concept screen plugin. New screens must keep being added (999 section 4.2, rawdev 2026-11-01). Several plugins can be attached to one piece of work, so history continues even when a new screen is attached in the middle of the work.
- **License and publication.** The core, the host screen, the SDK and the default story plugin are Apache-2.0, and examples and documents are CC BY. The source is made public after stage 1, and a stable version of the contract is promised after stage 4 (999 section 4.2, rawdev 2026-11-01).
- **Conclusions of the three AIs.** The merging of section 9, the references of section 5.4, the order values of section 5.2, the instance records of section 5.1, the memo positions of section 5.6, the marking of one's own changes in section 7, the base revision contract of section 11.2, the stage 0 criteria of section 13.1, and the host connection of section 2.2 are the conclusions of 012 (2026-11-01, the three AIs). They are details within 999.
