# Story list plugin design (aic.story)

> English translation of [the Korean original](../../ko/plugins/story.md). The Korean file is the source.

The story list (`aic.story`, screen name "Story List") is a concept screen for work such as novels, scripts and serials, where you first settle the setting and then write scenes one at a time. People see and edit facts and scenes on a screen in the browser, and the AI reads the same content as text through MCP tools and changes it with operations. It is the first AIC plugin (the concept screen of the first loop, [011](../history/011_first_loop_detail_design.md)), and it ships in the install package with the core. The folder is `packages/plugin-story`, the current version is 0.5.0, and `dataVersion` has been 1 from the start.

This document describes only the current shape. How the body text, time and world lines, and scene groups were settled through discussion and experiments is in [Novel plugin](novel.md). The detailed manual that people and AI read together is `packages/plugin-story/docs/manual.md` (English).

## 1. What the screen does

The screen has five things.

- **Facts**: settled things that apply to the whole story. They record the background of characters and places, events that happened, and the rules of the world.
- **Scenes**: the unit in which the story is turned into prose. For each scene, short **lines** record what happens in that scene. The order of the scene list is the order of the novel (reading order).
- **Body**: the novel's sentences for a scene. It is a list of paragraphs, and it is text that people and AI have settled.
- **Characters and places**: the things the text points to by name. In operation names they are called node. Two nodes can have a named **relation** between them.
- **Stickers**: marks that attach a memo from the core memo box to a row on this screen.

People and the AI write lines for each scene while looking at the facts. The AI uses those lines and facts as material to make the body of a scene as an **output**, and only what a person reads and picks is **adopted** into the body. An output before adoption is only a proposal, not something settled. After adoption, people and the AI edit it paragraph by paragraph.

When a time inside the story is written on facts and scenes, facts are listed in the order of events, and scenes can be viewed in reading order or in the order of events. When there are many scenes, they are bundled into **groups** of several levels (parts, chapters), like folders.

Here is why outputs and the body are kept apart. An output is shared material that the core keeps, and it does not change. The body is the work itself, so people must polish the sentences directly, the polishing must remain in history, and changes by people and the AI must merge. So only settled text is adopted into the plugin's records ([999 section 2](../history/999_decisions.md), [033](../history/033_shared_artifacts_detail_design.md)).

## 2. record

| Kind | id prefix | Content |
| --- | --- | --- |
| `node` | `n` | `name`, `kind` (any word, `character` if left out), `note` |
| `relation` | `r` | `a`, `b` (node ids), `name` (any word, `related` if left out) |
| `row` | fact `f`, scene `s` | `list` (`fact` or `scene`), `order`, `title` (may be empty), `time` of a fact, `meta`, `group` of a scene |
| `line` | `l` | `parent` (row id), `order`, `text` (list of text segments) |
| `para` | `b` | `scene` (scene id), `order`, `text` (list of text segments). One body paragraph |
| `group` | `g` | `title`, `parent` (the containing group, null at the top level), `order` |
| `sticker` | `st` | `memo` (core memo id), `target` (what it is attached to, null for the work area), `basis` (`target` or `canvas`), `pos` |
| `world` | `w` | `name`, `calendar` (calendar id or the built-in `earth`), `note` |
| `calendar` | `cal` | `data` (calendar data, section 4) |
| `settings` | `cfg` | `defaultCalendar`. One per work |

- Order values (`order`) are made with the SDK's `orderBetween`. Lines have an order only inside the fact or scene that holds them, and paragraphs only inside their scene. When a scene moves, its lines and body go with it.
- Each paragraph is one record. Only with paragraph units does editing one paragraph remain as a change to that paragraph, and people and the AI do not collide when they edit different paragraphs.
- A fact's `time` and a scene's `meta.time` are a range of absolute time `{ lo, hi, written: { world, text } }` (section 4).
- `meta` is the row's metadata. A fact has `worlds` (the world lines it belongs to). A scene has `facts` (the facts it covers), `pov` (point of view character), `time` (the time of a scene that covers no fact) and `worlds` (the world lines it belongs to).
- A scene is in only one group. Scenes and groups in the same place (the same group or the top level) are compared together by `order`, so they can be mixed within one level. Facts are not grouped.
- Whether a scene has a body is not marked separately. If any `para` points to the scene, it has a body. Which output the body came from is not written in the record either. The output id remains in the revision of the adopt operation.
- Records of old work may lack `time`, `meta` and `group`, and are read as if those are absent. That is why `dataVersion` has stayed 1 from 0.1.0 until now.

### 2.1 Marks in text

The `text` of lines and paragraphs is a list that mixes text and marks (the SDK's `Segment`). In text exchanged with the AI, it is written like `[철수](n1)`.

- If the text in brackets is the same as the node name, the marked places change too when the name changes. If it differs, like `[그](n1)`, those letters stay as they are. When it differs, the check gives a notice (`display_text_differs`).
- Facts and scenes are not referred to by writing their number as text, but by id like `[장면 1](s1)`. The screen always shows the current number.
- Things made in the same request get a `$name` through `as` and are pointed to like `[윗마을]($village)`.
- Marks in lines and paragraphs point only to nodes, facts and scenes. Body paragraphs are pointed to like `[문단](b3)` only in memos and conversation. There is no need to point to another paragraph inside novel sentences, and a paragraph has no name that would change along with it. Putting one in a line is rejected with `INVALID_INPUT`.
- Paragraphs adopted from an output come in as plain text without marks. Marking nodes with short names by matching letters would bind the wrong places, so marks are not added automatically.

### 2.2 References and checks

The references that `extractRefs` gives are as follows. A hard reference blocks a request that removes its target, or becomes a conflict when merging. With a soft reference, the row remains even if the target is removed, and the core gives the notice "the target it pointed to was removed".

| Reference | Where | Nature |
| --- | --- | --- |
| `parent` | `parent` of a line, `scene` of a paragraph | hard |
| `node_mark`, `row_mark` | marks in text | hard |
| `relation_end` | `a`, `b` of a relation | hard |
| `in_group` | `group` of a scene, `parent` of a group | hard |
| `world_calendar`, `default_calendar` | the calendar of a world line and of the settings (except the built-in `earth`) | hard |
| `sticker_memo`, `sticker_target` | sticker | soft |
| `meta_fact`, `meta_pov`, `meta_world`, `time_world` | world lines in metadata and time | soft |

`validate` rejects these cases: `dangling_ref` (the target does not exist, or an unchanged record points hard at a removed target), `sticker_not_memo`, `relation_same_node`, `group_not_scene` (a fact put into a group), `group_not_group`, `group_cycle` (a group inside itself) and `para_not_in_scene`. The world line chosen when a time was written (`written.world`) is kept even if it is removed. This is to show what was written as it was written.

If two participants move two groups into each other at the same time, the core's merge does not see a conflict because they are different records, and no check runs either, so a cycle can remain. In that case the plugin spreads the groups in the cycle, in id order, at the end of the top level, so that the screen and the text are always a tree and no scene is lost. Moving one visible group once breaks the cycle.

## 3. Operations

There are 32 operations. The people's screen and the AI use the same operations.

| Group | Operations |
| --- | --- |
| Characters and places | `node.add`, `node.update`, `node.remove` |
| Relations | `relation.add`, `relation.update`, `relation.remove` |
| Facts and scenes | `row.add`, `row.move`, `row.update`, `row.remove` |
| Groups | `group.add`, `group.update`, `group.move`, `group.remove` |
| Lines | `line.add`, `line.update`, `line.remove` |
| Body | `para.add`, `para.update`, `para.remove`, `para.move`, `body.adopt` |
| Stickers | `sticker.add`, `sticker.attach`, `sticker.move`, `sticker.remove` |
| World lines and calendars | `world.add`, `world.update`, `world.remove`, `calendar.set`, `calendar.remove`, `calendar.setDefault` |

The detailed description of the inputs is in the operation descriptions of `describe()`, and the AI reads them with `describe_document`. Below are the rules for each operation that are hard to learn from the descriptions alone.

**Where things go.**

- `after` of `row.add` and `row.move` is the id of the row that comes before, and null means the very front. For scenes it must be a scene or group in the same group, otherwise the request is rejected.
- If the scene's `group` (a group's `parent`) is given, it goes inside that. If not, it goes where `after` is.
- If both are left out, it depends on the operation. `row.add` puts the row right after the last scene in reading order (inside the group that holds that scene). It is natural for the AI's next scene to follow the last chapter. `group.add` makes the group where the frontmost of its `items` was if `items` is given, otherwise at the end of the top level. Grouping a few scenes at their place is common. `row.move` and `group.move` do not know where to move, so they reject with "after or group is required".
- A position reference (the notice that a neighboring row was removed when merging) remains only when `after` was given.

**Editing.**

- `row.update` changes only the fields given (`title`, `time`, `meta`). If no field is given, it is `INVALID_INPUT`. To clear a title, send empty text. `meta` also changes only the fields given, and fields that are null are removed.
- Giving `time` to a scene is rejected with a notice to use `meta.time`. Giving `time` in a fact's `meta` is rejected with a notice to use `time`.
- Facts with a time are listed in the order of events, so `row.move` is not rejected, but only `order` changes and the visible position stays the same.
- When `node.update` changes a name, the places marked with letters equal to the name change too.
- The summary of `para.update` trims the identical text at the front and back of the text before and after the edit, and records the changed part with its surroundings (12 characters before and after, up to 80 in total). If only the front were cut, you could not see what changed when the change is near the end. If the text is the same, it is not rejected and records "nothing changed"; if only the marks changed, it says so. The summary of `para.add` and `para.remove` is the first 40 characters of the paragraph.

**Removing.**

- `row.remove` removes the row's lines too, and for a scene also its body paragraphs.
- `node.remove` removes that node's relations too. Memos and stickers stay.
- When a node, fact or scene is removed, the marks in other lines and paragraphs that pointed to it become plain text.
- `group.remove` removes only the group, and the scenes and groups inside move up one level to where the group was. This is so that scenes are not lost by mistake.
- `calendar.remove` is rejected if a world line uses the calendar or it is the work's default calendar. The built-in Earth calendar cannot be edited or removed.
- There is no operation that moves a paragraph to another scene. Remove it and add it to that scene.

**Adopting (`body.adopt`).** Puts the per-scene text of an output into that scene's body paragraphs.

- The output is not passed as operation input but through the `artifact: { id, keys? }` field of the `apply_operation` request. `keys` are scene ids, and if left out, all scenes of the output. Plugin logic cannot read the core's store, so the core reads the output and passes it as `CallContext.artifact`. The operation description has `usesArtifact: true`.
- Cases the core rejects first: `TARGET_NOT_FOUND` if it is not an output of this work, `INVALID_INPUT` if `keys` is empty, has duplicates or has scenes not in the output, and `RESOURCE_LIMIT` if the total text passed is over 1MB. Then the AI narrows the range with `keys`.
- If called without `artifact`, the plugin rejects with `INVALID_INPUT` (`artifact_required`). When a person adopts on the screen, the request has the same shape.
- Every line break is a paragraph boundary. Empty lines are dropped, and leading and trailing spaces are trimmed on each line. Dialogue in novels is often split line by line without empty lines. Adopting the same output twice gives the same paragraphs.
- If `mode` is `replace` (the default), all current paragraphs are removed and new ones put in; if `append`, they are added after the last paragraph. Either way it is one revision.
- Scenes that are currently removed, and scenes whose text in the output is empty, are skipped and noted in the summary. Empty text does not erase a body. Clearing a body is the job of `para.remove`. If there is no scene to adopt at all, it rejects with "No scene to adopt", so that no empty revision with only a cause is made.
- The summary records what was actually adopted, with the number of paragraphs and the mode for each scene. The mark "an output that contains unconfirmed changes" is written only once by the core, in the "passed and operated" line of `read_changes`, so it is not put in the plugin summary.
- Adopting only one part of an output, and adopting an output that is not text, do not exist.

**Stickers.** The memo itself is in the core's memo box (`core.memo.add`, [029](../history/029_core_memo_detail_design.md)), and a sticker is only a mark that says "this memo was attached to this row"; it has no text. Targets are facts, scenes, lines, paragraphs, and characters and places. Without a target, it is placed in the work area. Stickers whose target or memo was removed are not drawn on the screen, and appear as "hidden because the target was removed" in the text the AI reads.

## 4. Time, calendars, world lines

Time is the time inside the story. The aim is to list facts vertically in time order, with scenes attached beside them.

**Absolute time.** A work has one time standard. A time is a number of nanoseconds on that standard, a signed integer with no limit on range. 0 is 0:00 on January 1, 1970 in the Earth calendar. The code computes with `BigInt` and keeps it as decimal text in records and JSON, because large values break as JSON numbers. No fractions are used, so the same input always gives the same result.

**Ranges.** One value is a range `[lo, hi)`. "1999" is the whole year, and "December 1999" is that month. The width of the range goes down to the unit that was written, so there is no separate precision field. Order is set by `lo`, then by `hi` if equal, so "1999" comes before "December 1999". `written` keeps the text as written and the world line chosen at that time.

**Writing.** People and the AI write time as text (`time: { text, world? }`). The plugin reads the text with that world line's calendar and computes the range. If `world` is left out, it is the fact's first world line (in name order), or the work's default calendar if there is no world line. Write from the largest unit and stop at the unit you want. In the Earth calendar write like `1999년 12월 31일 23시 5분`, `기원전 300년` or `3억 년 전`, and large numbers may take 만, 억, 조, 경. "쯤" and "?" remain only in the text and do not affect the range. Text the calendar cannot read is rejected with `INVALID_INPUT` (`time_unreadable`), and the rejection message gives an example in that calendar (like "1999년 3월 4일"). If the absolute time cannot be computed, there is nothing to store. Words such as "the morning of the second day" or seasons are written in lines.

"년", "일" and the calendar's month names are part of the shape for writing time, so they stay as they are even when people write the story in another language.

**Showing.** Absolute time is turned into text with the viewer's calendar. When filtered by one world line, it is that world line's calendar. When viewing all, each fact uses the calendar of its own first world line, or the default calendar if it has none. When a calendar is edited, the stored time stays the same and only the shown text changes.

**Calendars.** A calendar is data, not code. It sets a name, an epoch (`epoch`), the length of one second (`secondNs`), the units within a day (`day`, for example hours 24, minutes 60, seconds 60), the months of a year and their days (`months`), leap years (`leap`, rules that add a day to a month) and eras (`eras`). Weekdays, seasons and moon phases do not exist yet.

- There is a built-in Earth calendar (id `earth`, Gregorian), and if nothing is set, every time is in the Earth calendar. The Earth calendar cannot be edited but can be copied.
- Giving `data.base: "earth"` to `calendar.set` lets you write only the fields that differ from the Earth calendar. To drop inherited leap years or eras, give null in that field. The epoch and the start of eras also accept `{ text: "2026년", calendar? }` instead of absolute time text.
- Leap year rules are computed with that calendar's own years (the epoch is year 1). So if you copy the Earth calendar and move only the epoch, February 29 can differ from the Earth calendar.
- The start of a year is computed directly from a table of the leap year cycle, so even 300 million years do not go through years one by one.
- If there is only one world, do not make world lines; set its calendar as the work's default calendar with `calendar.setDefault`.

**World lines.** Make them when there are two or more worlds whose calendars or flow of time differ. When the same story is written in two or more branches, each branch gets a world line too, and facts used in both branches are put into both world lines. Representing the branches of a story as world lines, instead of as a separate concept, is rawdev's decision (2026-11-10). When a world line is removed, it drops out of the world lines of facts and scenes, and times written with that world line are shown in the default calendar.

**Time and world lines of scenes.** A scene's time comes from the facts it covers (`meta.facts`). If it covers several facts, it runs from the earliest fact to the latest, and the screen adds "(from facts)". So `meta.time` is not written on scenes that cover facts, only on scenes that cover no fact. Put in `facts` only the facts that actually happen inside the scene. If you put in background facts that a character only remembers or mentions, the scene's time widens to that background. A scene's world lines are `meta.worlds` if written, otherwise the world lines of the facts it covers, gathered together.

**Metadata only for what ordering needs.** Things such as narrative perspective, place or a flashback frame are not fields; they are written in human words in the scene's lines. Settling them with a few fields makes the narration clumsy (rawdev 2026-11-09, [novel.md section 16.9](novel.md) item 13).

**Bands of empty time.** In the fact list, when the gap between two neighboring facts is more than ten times the usual gap, a band like "gap of ≈ 40년" is inserted. The usual gap is the median of the gaps greater than 0. 0 is left out so that no band appears even when many facts share a time. Facts with no time gather under "No time".

## 5. What the AI reads

This screen is all text, so the AI reads it with `read_concept` alone. There are no pictures, so there is no `read_image` or `read_content`, and the plugin has no `renderOutput` or `readContent` (0.4.7, rawdev 2026-11-26). This follows the core's decision that the plugin writes in aiGuide what to read with and when ([032 section 38](../history/032_common_protocol_detail_design.md)).

**Full read.** Reading without a range gives characters and places, relations, facts (order of events), scenes (reading order) and stickers, and if there are world lines or other calendars, a "World lines and calendars" section is added. Groups appear as `Group (g1) "…": N scenes` lines, and what is inside is indented by two spaces. For the body, only scenes with a body show the number of paragraphs and the first sentence of the first paragraph. This keeps the skeleton of facts and scenes visible even when the novel grows long.

```text
Facts
- (f1) [time 1999년 12월] l1: In the winter when he was twelve, [Tom](n1) lived in [the upper village](n2)

Scenes
Group (g1) "Chapter 1 Winter": 1 scene
  1. (s1) title "The snowy road" [facts f1. point of view Tom(n1). time 1999년 12월 (from facts)] l2: [Tom](n1) walks along the snowy road
     Body: 3 paragraphs. First paragraph: It was a morning when the snow was knee-deep.
```

**Range read.** Giving one scene id or a list in `scope` gives the whole body of those scenes with paragraph ids, and scenes with no body show "Body (none)". Along with it come the nodes that appear in those scenes (through marks in lines and paragraphs), the relations between those nodes, the facts connected to those scenes (all facts if any of the scenes has none connected), the stickers attached to those scenes, lines and paragraphs, and the group rows that hold those scenes. Facts left out are written as one line with their number, and empty headings are left out. Since 0.8.0 `scope` also accepts the ids of facts, paragraphs, nodes, lines, relations, stickers and groups, and they can be mixed (rawdev 2026-12-12, so that core links can point at them). A paragraph gives its text, its scene and its position. A node gives its note, its relations and the list of scenes it appears in, without their bodies. World line and calendar ids give `INVALID_INPUT`, and an unknown id gives `TARGET_NOT_FOUND`. The text of a full read and of generation material did not change. The result of a range read has the ids of the records shown (`records`), so the core picks the memos that touch that range.

**Changes by other participants.** Changes a person has not confirmed yet are attached by the core, as the content of the changed records, under "changes by other participants" in the `read_concept` text ([032 section 18](../history/032_common_protocol_detail_design.md)). The AI treats them as text the person settled and continues from them. The AI's own changes that are not yet in the common state get a `*`.

**The JSON the screen receives.** The screen must receive everything at once, so the JSON contains the whole body even in a full read. The fields are `nodes`, `relations`, `facts` (order of events, with the text shown per time and world line, `shownIn`), `scenes` (body `body`, `meta`, the world lines it belongs to `worlds` and their source `worldsFrom`, the scene's time `time` and `timeFrom`, `timeTo`, `group`), `groups` (expanded order, `depth`, `items`, number of scenes), `sceneRoot`, `worlds`, `calendars` (including the Earth calendar), `defaultCalendar`, `timeline` (the listing and bands for viewing all and for each world line) and `stickers`.

**Generation material (`prepareGeneration`).** The only medium accepted is text (`text`). The range is a list of scene ids, and empty means all scenes. The material text starts with the sentence "write the body in the language the person uses, and do not switch to English because the notes below are in English", followed by facts in order of events with their times, then for each scene its lines and "Facts this scene covers:" and "Point of view:" lines. Scenes with a body get all their paragraphs under a "Settled body" heading. Memos and stickers are added by the core. The section key is the scene id, and a section's `content` is the scene's title, its lines (in stored form) and its paragraphs. After making an output, the core compares this text to see whether a scene changed, so editing one sentence of the body shows "scene changed" in the output tab. The `content` of a scene with no body has no body field, so old outputs do not look changed. Character names are not included, so a name change is caught in the material text.

**Text picked in an output (`interpretSelection`).** When a person picks text in the output tab and speaks, the candidates are the nodes whose names appear in the picked text, and, among the scene paragraphs in the picked range, the paragraphs whose text without marks contains the picked text exactly.

**What was picked on the screen (`describeSelection`).** A selection of format `aic.story/selection-1` is read again against the current state and turned into text. For a row it gives the name, time, containing group, lines (up to 12, with the number left if more), and for a scene whether it has a body plus the words "put this scene id in scope to read it". For a character or place it gives the kind and description. After that, things that were removed are written as `gone`.

**Names (`resolveTarget`).** It returns a name people can read: the name for a node, a name like "Scene 2: …" for a row, a name like "paragraph b3 of the scene" for a paragraph, and also names for world lines, calendars, settings and groups.

## 6. AI guidance

The `aiGuide` of `describe()` is in English and runs in this order.

1. Read this screen with `read_concept` alone. When the body is needed or a few scenes are looked at in detail, put scene ids in `scope`.
2. What the person says or edits is settled, so write it in facts or scenes. Even if the range is unclear, do not put it off as a memo; write it in a narrow place (that scene's lines) and then ask. Do not copy the person's words letter for letter; write the meaning you understood, making clear which winter "that winter" is and who "he" is. This lets the person check the AI's understanding by looking at the screen.
3. Body: when writing for the first time or rewriting a whole scene, make an output with `begin_generation` for the person to see, and fix one or two sentences with `para.update`. Leave the material's "Settled body" as it is unless the person asked for that part to be rewritten. If editing lines makes them differ from the body, ask whether to edit the body too. Body sentences are not fact rows, so to use them as facts of the world, move them into fact rows. Write the body in the language the person uses and do not switch to English.
4. Adopting: adopt with `body.adopt` only when the person says to go with that output. Attach `artifact` to the request and put only the scenes to adopt in `keys`.
5. Time: the rules of section 4. A calendar is a matter of the work's world, so unless the person says otherwise, write in the Earth calendar and say that you did. If the person wants a special calendar, make it without asking permission first, then tell them its shape. If the person says "that happens after the war", change the time of the fact, not the order of scenes.
6. Groups: use `items` of `group.add` to group a few scenes. If the person did not ask for grouping, first show how you would group them and ask.
7. Moving data: section 9. It says what fields the list from `export_data` has, what fields `import_data` takes and its three places, that time, groups and marks are not imported so the AI adds them with operations afterwards if the person wants them, and that importing again from the same screen updates the rows made before.

`markGuide` is the mark rules of section 2.1. The manual's "What to ask the person first" section gathers what to ask the person first: adopting an output, editing body text the person did not ask to be rewritten, when changing lines makes them differ from the body, attaching and detaching stickers, removing a memo that has stickers, making groups the person did not ask for, and dropping the person's change in a conflict.

Only the screen text follows the person's language. The manifest, manual, samples, aiGuide and the text the logic gives (row names like "Scene 1", summaries, rejection messages) are in English. Stored default values (`character` for a new character, `related` for a new relation) are work data too, so they stay in English. This is because the registry site is run in English (rawdev 2026-11-25).

## 7. Screen

The screen is one file, `ui/index.html`. The fact list and the scene list use the whole screen, and fields and tools that need not always be visible sit behind buttons (rawdev 2026-11-24, "keep it simple, but information that must be seen at a glance must be shown"). No feature was removed.

- **Middle panel**: [Facts] and [Scenes] tabs at the top, and only one list is shown at a time. A tab shows its row count and a ● when there are unconfirmed changes or conflicts. On the right of the tab row are a person-shaped button and [+ Memo].
- **Left panel**: characters and places, relations, things the AI removed, and the change log. It starts closed and opens with the person-shaped button or by clicking a name in the text. While it is closed, a conflict or a change by the AI puts a ● on the button, and a new conflict in characters, places or relations opens it once by itself.
- **Notices**: notices a person must act on are always shown above the list.
- **Right panel**: opens only when there are stickers or while writing a new memo.
- **Scene list header**: only [+ Scene] and [⋯]. List and Read through, Reading order and Order of events, adopting all from the latest output, [+ Group], and expanding all groups are in the [⋯] menu. When the current view is not the list, the name of that view and ✕ appear beside the title.
- **Fact list header**: [+ Fact] and a globe-shaped world line button. The world line button opens a small panel for making and editing world lines and calendars. The calendar editing panel shows fields only when the eras have the shape "one era from the epoch and one before it" and there is one leap year rule; for other shapes it says to ask the AI to edit it. This is so that the screen does not change a calendar the AI made without anyone knowing.
- **Rows**: only one row is expanded at a time. An expanded row shows its lines, one metadata line (time, world lines, covered facts, point of view) and tools. Clicking a line or paragraph opens an edit field; Enter saves and Esc cancels. Typing `[` in the edit field shows a list of names. A bare name like `[Tom]` becomes a mark if there is exactly one node with that name, asks which one if there are several, and asks whether to make a character or place or keep it as plain text if there is none. Removing takes two clicks.
- **Body**: appears folded under the scene row as "▸ Body text: N paragraphs". If there are unconfirmed paragraphs changed by the AI, an open edit field, or a scene picked in the output tab, it is shown expanded even when folded. What the person checks is only what the screen drew.
- **Adopting**: [Adopt] on a scene row uses the host's `readArtifacts` to show the outputs that contain that scene, newest first, shows that scene's text in the chosen output, and then adopts it with [Replace] or [Append]. Adopting all in [⋯] first shows, for the newest output, how many scenes will change and how many scenes' bodies will disappear.
- **Output tab and highlight**: when a person clicks or picks a scene in the host's output tab, the host sends a `focus` event, and the screen switches to the scene tab, highlights that scene and expands its body. This lets people compare a new output with the current body side by side ([030 section 7](../history/030_stage3_text_artifact_detail_design.md)).
- **Read through**: hides lines, metadata and tools, and shows only scene numbers, titles and bodies in order. All groups are expanded, with group names as headings. Paragraphs can be edited here too.
- **Order of events view**: facts in order of events on the left, and on the right the cards of the scenes covering each fact, stacked in reading order. Scenes that treat the same event through the eyes of different characters gather here. Where card numbers get smaller going down is a flashback. Dragging a card next to a fact adds that fact to the scene's `facts`; this is the only drag in this view.
- **Groups**: appear as a header row (▸ name, number of scenes) and start folded. When dragging, the upper half of a scene row means before and the lower half means after; on a group header row the top 30% means before, the bottom 30% (only when folded) means after, and the middle means at the end inside it. Groups that hold changes by the AI, conflicts, a picked scene or an edit field are shown expanded even when folded.
- **World line chips**: clicking a chip in the fact list header leaves only the facts and scenes of that world line, and times are shown in that world line's calendar. Scene numbers stay the numbers from the full list. Groups with no visible scene are hidden.
- **Search and pages**: a search field appears when there are six or more facts or scenes. Only rows that contain all the space-separated words are shown, and when searching scenes, only the matching scenes are shown without groups, with the name of the group that holds each. One page holds 20 facts or scenes, or 12 characters and places or relations.
- **Telling the AI**: when rows, characters or places, or body paragraphs are selected, a message field and [Send] appear at the top center of the screen, and the list moves down by that much. Selecting works like a file list (0.5.0, [novel.md section 25](novel.md)). A plain click selects only the item clicked and clears the rest. It also expands a folded row, and on a paragraph it opens the edit field. Clicking with Ctrl or Cmd held adds or removes one item. Clicking with Shift held takes the item last picked with a plain click or Ctrl or Cmd as the anchor, and selects every item of the same kind from the anchor to the clicked item, in the order shown on screen. Rows follow the list after filters and search, names follow the left panel, and paragraphs follow reading order. In Read through, a paragraph range runs through all scenes; in the list view it stays inside the row that holds the paragraph. Another Shift click from the same anchor replaces the earlier range, and items picked with Ctrl or Cmd stay. Shift does not expand a row or open the edit field. If the anchor is of another kind or is gone, Shift adds only the clicked item. Esc or clicking an empty spot clears the whole selection. Sending puts the selection into `shareSelection`: items picked one by one in the order clicked, and a Shift range in screen order, with `role` `change`. The selection has the shape `{ format: "aic.story/selection-1", rev, records, labels }`, and unconfirmed rows and paragraphs of other participants (`$` temporary ids) are left out. The AI reads a picked paragraph with the scene that holds it, its position in that scene and its current text, and changes it with `para.update`. `setPick`, which only marks a selection, is not used. The field does not appear in a view-only screen, while dragging, or on a host without `capabilities().conceptSelection`.
- **View-only screen**: at start it reads `capabilities()` once, and if `edit` is false, it hides the editing tools and sends no operations. Switching views and expanding bodies remain.
- **Screen language**: Korean only when `capabilities().language` is `"ko"`, English otherwise. The English source text is the key passed through `t()`, and the Korean is looked up in the `KO` dictionary in the same file, because the screen is in a sandbox and cannot read other files.
- **Narrow window**: at 1000px or less, everything stacks in one column and stickers are lined up at the bottom.

Expanding, folding, search, pages and the chosen view are all screen state and are not stored. Rules such as confirmation, conflict cards and the change log are common rules of the core.

## 8. Output

This plugin makes no file output. There is no `renderOutput`, so the screen has no save button, and there is no picture to read with `read_image`.

The outputs of this screen are text outputs made by the core's generation tools. The AI gets material with `begin_generation`, and puts into `finish_generation` text that starts each scene with a `<<scene id>>` marker line. The output appears in the host's output tab, and the AI reads it again with `read_artifact`. Several consecutive scenes are made at once as a list, so that the connections between scenes go into the material. When a person asks to fix an output, the AI does not edit the output's text but edits facts or scenes and makes it again. A remade output gets a new id, and the body does not change. An output becomes part of the work only after the adoption in sections 7 and 3.

## 9. Moving data (2026-12-07, core exchange, second batch)

The story gives a list of rows (facts and scenes) and takes a list of the same shape. This is not the same as adopting an output into the body (`body.adopt` in section 3). The import calls `row.add`, `row.update`, `line.add`, `line.update`, `line.remove`, `para.add`, `para.update` and `para.remove` one after another, as a plan does, so places, order and the refusal of empty text are the same as for operations.

- **What it gives.** A list with the facts first, in the order the screen shows them (facts with a time in the order of events, then facts without a time), and then the scenes in reading order. Each item has `kind` (`fact` or `scene`), `title` (only when there is one), `time` (the text as the person wrote it, only for facts and for scenes with their own time), `group` (title of the group that holds the scene), `lines` and `body` (the body paragraphs of a scene). Lines and body are plain text in which marks are written as the names they show, without ids. Scopes: row ids in `records` (the whole row), line ids (only those lines of their row), paragraph ids (only those paragraphs of their scene), or a selection the person sent, read from the rows and paragraphs the screen wrote; characters and places in it are skipped. `notIncluded` lists, only when there are some, characters and places, relations, stickers, world lines, calendars, row metadata (facts covered, point of view, world lines) and marks turned into plain text.
- **What it takes.** A list with `title`, `kind` (`fact` or `scene`, a scene when left out), `lines` and `body`. `title` is not required, because facts on this screen often have no title. Time and group are not taken, so the core drops them: a time has to be read with this work's calendars, and groups are the structure of this story. Text is not read for marks and stays one plain text segment, because `[Mina](n1)` from another screen does not point to a character of this screen. There are three places. `append` puts facts at the end of the facts and scenes right after the last scene in reading order (inside that scene's group), the same as the default of `row.add`. `after` puts facts after `at` when it is a fact, and scenes after `at` when it is a scene or a group, in the order of the data. `group` puts scenes at the end of the group in `at`. Items of the other list (for example facts in data imported with `group`) are not refused but go to the end of their list, and the summary says where they went, so that one piece of data need not be split into facts and scenes and imported twice. Blank lines and paragraphs, the body of facts, and items with no title, lines or body are not made and are listed in `dropped`. Text exactly equal to a temporary name of this import (like `$~0.1`) is refused by the core with `data_not_accepted`, the same for every screen, because the core would turn it into an id. Text of the same form that is not a name this import used stays as it is (draft_plugin_exchange.md section 5.2).
- **Importing again** from the same screen updates the rows made before instead of adding new ones. Only the title, lines and body that the data has are changed; fields the data does not have stay as they are. Lines and paragraphs are compared first with first, second with second: when the shown text is the same they are kept with their marks, when it differs they are rewritten, extra ones are removed and missing ones are added at the end. So unchanged lines and paragraphs keep their ids and the stickers on them. Stickers on removed lines and paragraphs stay, as with the remove operations, and the summary gives their count. Rows are not moved. Importing as a scene what was made as a fact before, or the other way round, is refused.
- **Speed.** As in the tree, the import's state (`stepper`) carries four tables, updated with every change: `TYPED` (records of each type), `KIDS` (the lines of each row and the paragraphs of each scene, in order), `NEST` (the scenes and groups in each group, in order) and `FACTS` (the facts in order). So adding a scene does not rebuild and sort the scene tree. States from the core have no tables and are scanned as before. Also, only when the import calls them, `row.add` does not copy every record and `para.update` does not look for the changed part for its summary. 300 scenes with 20 paragraphs each (6000 paragraphs) take about 0.4 s in the runner on this computer, and importing them again with every paragraph changed about 0.35 s (the limit is 2 s per call). Without `NEST` and `FACTS`, 600 scenes with no paragraphs went over the limit. When the data is too large for one import, the core says to split it with `part_too_large`.
- **Checks.** `logic/exchange.test.ts` (9 tests): the declaration; the order of the export and `notIncluded`; scopes (rows, lines, paragraphs, a selection, a removed selection); importing into another story and importing again (stickers that stay, and nothing changed when the same data comes again); a list from another screen with `map`, and a wrong `at` refused; the order for each place; plain text, `dropped` and refusals; 6000 paragraphs within the runner's default limits, then `validate`, and importing them again with every paragraph changed; the import's changes against the same operations sent one at a time to `plan` (which has no tables and scans).

## 10. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of this screen with `show_on_screen`, the screen paints them in the AI highlight color, unfolds them and scrolls to them (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`. It is a list screen without zoom, so `zoom` is not used.

- **What it paints.** A fact or a scene paints its row, a line paints that line, a body paragraph paints that paragraph, and a scene group paints the group's head. A character or place paints its item in the side panel, and a relation paints that relation there. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick and the work are not touched. Records this screen has no place to paint, such as stickers, are left out; if none is left, only the band shows.
- **Bringing it into view.** It happens once, at the first drawing. The screen moves to the tab (facts or scenes) of the first record, opens that row, and opens the folded groups above it. For a body paragraph it opens the body; for a character, place or relation it opens the side panel. If the row is on another page of the list, the screen goes to that page, and a search or world filter that hides it is cleared. Then it scrolls to the first painted place in the order the AI gave. Painted rows stay open while painted. What it opened stays open, as if the person had opened it.
- **When it clears.** It clears when the person clicks anywhere on the screen outside the painted places, and the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Clicking inside a painted place keeps it. A `show-clear` (the person closed the band) and the next `show` also clear it. Time alone does not clear it.
- **Records the screen does not know yet.** A record the screen has not read yet is brought into view and painted after the screen reads the next change.
- **Shared module.** Reading the message is in `@aic/plugin-sdk/show`, and `build.mjs` copies it between `// show:begin` and `// show:end` in `ui/index.html`, the same way as the five other screens.
- **Checks.** `tests/e2e/story-show.test.ts` (6 tests): `supports` in `ready`; a line in a folded group while the facts tab is shown (switching the tab, opening the group, scrolling once, the pick staying the same, ignoring the same id); a paragraph, a character and a relation (opening the body and the side panel, scrolling to the first one); a fact on another page and one hidden by a search; clicking elsewhere versus inside a painted place, and `show-clear`; a record not known yet. `tests/e2e/story-rendered.test.ts` checks the shape of `ready`.

## 11. Versions

`dataVersion` has been 1 from the start, because added record kinds and fields keep old records readable as they are. With the same `dataVersion`, the core opens a work even if the package version differs, and when new code writes for the first time it puts a version revision in the common history and raises the instance's version. The version is never lowered ([033 section 4.3](../history/033_shared_artifacts_detail_design.md)).

| Version | Date | What changed |
| --- | --- | --- |
| 0.1.0 | 2026-11-02 | First loop: characters and places, relations, facts and scenes, lines. Memos moved to the core on 2026-11-07, leaving only stickers ([029](../history/029_core_memo_detail_design.md)). Round trip of scene text outputs ([030](../history/030_stage3_text_artifact_detail_design.md)) |
| 0.2.0 | 2026-11-09 | Body paragraphs (`para`) and adopting (`body.adopt`) |
| 0.3.0 | 2026-11-09 | Time of facts, world lines and calendars, scene metadata, the order of events view, bands of empty time |
| 0.3.1 | 2026-11-10 | World lines of scenes (`meta.worlds`) |
| 0.4.0 | 2026-11-11 | Scene groups (`group`, four operations). Operations became 32 |
| 0.4.1 | 2026-11-25 | Simple screen (2026-11-24) |
| 0.4.2 | 2026-11-25 | English introduction and main icon put on the registry site |
| 0.4.3 | 2026-11-25 | Guidance text in English, name changed to Story List |
| 0.4.4 | 2026-11-25 | A field (at the top of the screen) for talking to the AI directly from an expanded row or a selected character |
| 0.4.5 | 2026-11-25 | Korean for the screen text |
| 0.4.6 | 2026-11-26 | Picking several items |
| 0.4.7 | 2026-11-26 | A sentence at the very start of aiGuide saying to read with `read_concept` alone |
| 0.5.0 | 2026-12-06 | Picking body paragraphs. Paragraphs are picked together with rows and names and sent to the AI. Picking now works like a file list: a plain click picks only that item, Ctrl or Cmd adds or removes one, and Shift picks a range |

The registry site cannot change the bundle of a version once uploaded, so the version is raised whenever what the site shows changes, such as the introduction or icon, even if the logic does not change.

## 12. Code and tests

| File | Content |
| --- | --- |
| `packages/plugin-story/manifest.json` | id, version, `dataVersion`, introduction (`about`, `examples`), `requires` (`os: "any"`, no outside tools), manual and samples |
| `packages/plugin-story/logic/index.ts` | records, 32 operations, `validate`, `extractRefs`, `project`, `prepareGeneration`, `interpretSelection`, `describeSelection`, `resolveTarget`, `exportData`, `importData`, aiGuide |
| `packages/plugin-story/logic/exchange.test.ts` | tests of moving data (section 9) |
| `packages/plugin-story/logic/calendar.ts` | checking calendar data, reading and writing time text, the built-in Earth calendar |
| `packages/plugin-story/build.mjs` | bundles the logic into one file (`dist/logic.js`) to put into QuickJS, and copies the shared module for places the AI shows into the screen file (section 10) |
| `packages/plugin-story/ui/index.html` | screen |
| `packages/plugin-story/docs/manual.md` | detailed manual. People read it with [Manual] in the plugin window, and the AI with `read_plugin_manual` |
| `packages/plugin-story/samples/` | two examples exported with `aic export-sample` from real work: `scene-body` (writing the setting, making a body and adopting it) and `time-and-groups` (writing times on facts and grouping scenes) |

The tests are `story-body`, `story-calendar`, `story-group`, `story-lang`, `story-rendered`, `story-selection`, `story-show` and `story-time` in `tests/e2e/`, and they are part of `npm test`. `story-lang` checks that every source text given to `t()` has a Korean entry, that there are no unused entries, and that `{name}` positions match. Moving data is checked by `packages/plugin-story/logic/exchange.test.ts`, which is part of `npm test` too.

## 13. Not decided yet

- Adopting only one part of an output, and adopting an output that is not text (a picture) into the body ([033 section 9](../history/033_shared_artifacts_detail_design.md)).
- The "settled things" of media that are not text, such as video storyboards or game dialogue. To be decided when record kinds for those media are needed.
- Limits on the number of characters in the body and on the read size.
- Weekdays, days outside months, moon phases and seasons in calendars.
- Sharing a time standard with other works. To be looked at after reading between plugins is decided.

## 14. Decision records

- The concept screen and the data and operations of the first loop: [011 sections 3, 5 and 6](../history/011_first_loop_detail_design.md), modules: [017 section 5.3](../history/017_first_loop_module_design.md)
- Moving memos to the core and keeping stickers: [029](../history/029_core_memo_detail_design.md)
- Round trip of scene text outputs and the highlight in the output tab: [030](../history/030_stage3_text_artifact_detail_design.md)
- Passing outputs through a request field, reading outputs on the screen, opening work with a different version: [033 section 4](../history/033_shared_artifacts_detail_design.md)
- Body, adopting, AI guidance, time and world lines, scene groups, the simple screen, the talking field, Korean for the screen text, picking several items, how to read, picking paragraphs: [Novel plugin sections 2 to 25](novel.md)
- The AI also reads a person's unconfirmed changes, and `scope` accepts one id or a list: [032 section 18](../history/032_common_protocol_detail_design.md)
- Concept screen selection (`shareSelection`, selection format): [032 section 30](../history/032_common_protocol_detail_design.md)
- Screen language: [032 section 36](../history/032_common_protocol_detail_design.md)
- The plugin writes in aiGuide what to read with and when: [032 section 38](../history/032_common_protocol_detail_design.md)
- Principles for sharing and adopting outputs: [999 section 2](../history/999_decisions.md), official plugins and license: [999 section 4.2](../history/999_decisions.md)
- Moving data between screens (`exportData`, `importData`): [data exchange draft, section 11 item 3](../history/draft_plugin_exchange.md), `packages/cli/plugin-guide.md` section 3.12
