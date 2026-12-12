# Mind map plugin design draft

> English translation of [the Korean original](../../ko/plugins/mindmap.md). The Korean file is the source.

2026-11-18, organized by Fable. `packages/plugin-mindmap` (aic.mindmap 0.1.0). rawdev asked for a mind map plugin as a new concept screen, answered the questions in section 9, and it was implemented on the same day. What rawdev decided is in section 1, and what was decided and checked during implementation is in section 11. Related documents are [tree](tree.md), [AI task tree](task-tree.md), [image editing](image-editing.md), [032 section 30](../history/032_common_protocol_detail_design.md) and [999 decision record](../history/999_decisions.md).

## 1. What rawdev decided

All nine items of section 9 were decided as proposed (rawdev 2026-11-18, "go ahead as proposed"). Only the sticker item was changed on the same day. The "proposals" in sections 2 to 8 below are settled by this decision.

- The package id is `aic.mindmap`, the screen name is "마인드맵" (mind map), and the folder is `packages/plugin-mindmap`.
- It is made as a new plugin separate from the tree. The node shape that overlaps with the tree (`parent`, `order`, `title`) and the inputs of the four node operations are kept the same.
- Node positions are not stored; the screen lays them out automatically. Only order and the side (left, right) of first-level branches are stored.
- Stickers can be put on nodes like the stickers of the tree plugin (rawdev 2026-11-18, "let it attach stickers like the stickers of the tree plugin"). At first we decided not to have stickers in the first version, but this was changed before seeing the implementation. The sticker record, operations and rules are the same as the tree (section 4). The picture shows only the memo count for each node, and the text is read in the side panel (section 6).
- Named links that join any two nodes are in the first version.
- Node content is limited to name, color and side. No description text, icons or pictures.
- There is one central topic. No floating topics.
- Pointing and talking (the common selection rules) and saving as an SVG file are in the first version.
- It starts from an empty screen without a built-in sample.

## 2. What the screen does

A screen that puts a topic in the center and spreads branches to both sides, so the whole idea is seen as one picture. The person clicks a branch or picks several in the picture and says things like "split this further" or "these two are the same story", and the AI reads and edits the same branches by id.

In the terms of 999 section 2, a node is each branch drawn in the picture, and there are two kinds of relation. One is containment, "it is under which branch", and the other is a link that joins two branches regardless of containment. Link names are free words (999 section 2, "relation names are free words").

## 3. How it differs from the tree plugin

The tree (`aic.tree`) and the mind map both handle nodes split into parents and children. Overlapping parts keep the same shape, and what only the mind map has is kept separate.

| | Tree (`aic.tree`) | Mind map (proposal) |
| --- | --- | --- |
| How it looks | An indented list. Read from top to bottom | A picture spread to both sides from a central topic. Seen as one page |
| What it fits | Ordered branches, sorting hundreds of memos into branches | Spreading ideas wide, seeing relationships between branches, talking while pointing at the picture |
| Node content | Name only | Name, branch color (set on a first-level branch and the ones below follow), the side a first-level branch sits on (left, right) |
| Relations between nodes | Parent and child only. Links and dependencies were removed (tree.md section 2) | Parent and child, and named links joining any two nodes |
| Stickers (memos) | The core feature. Memo text shows as notes below the node row and is edited in place | Attached with the same records and operations as the tree. The picture shows only the memo count on a node, and when a node is picked the text shows in the side panel and is edited there |
| Pointing and talking | None | Pick one or more nodes or links and send them to the AI with a message (the common selection of 032 section 30) |
| Output file | None | Save the current picture as an SVG file (proposal) |

What keeps the same shape is the node's `parent`, `order` and `title`, the inputs of the operations `node.add`, `node.update`, `node.move` and `node.remove`, and the sticker record and the operations `sticker.add`, `sticker.attach` and `sticker.remove`. The aim is to let the AI use the operations it used in the tree in the mind map as is. The logic code is copied from the tree and edited. There is no way for plugins to share code (plugin-guide section 1.1), and the tree and mind map versions must move separately.

It is a separate plugin because one screen is one plugin. Adding a picture view to the tree screen would mix the tree's sticker screen (collapsing, editing, handling hundreds of memos) with picture operations (dragging, zooming, links) on one screen. Having a tree and a mind map in one work and moving between them already works in the current structure. But the records of the two screens are separate, so tree nodes do not appear in the mind map automatically.

## 4. Records and operations (proposal)

| record | id prefix | Content |
| --- | --- | --- |
| node | `n` | `parent` (null for the central topic), `order`, `title`, `side` (`left` or `right` only for first-level branches, null for the rest), `color` (one of the set color names, or null) |
| link | `ln` | `from`, `to` (both node ids), `label` (can be empty) |
| sticker | `st` | `memo` (core memo id), `node` (id of the node it is on). No text is kept |

- There is one central topic. A new work starts from an empty screen, and the AI writes the topic the person said in the center (the same as the tree).
- Node positions are not stored. The screen lays them out automatically from only `parent`, `order` and `side`. The reasons are in section 5.
- If a first-level branch is made without `side`, the logic puts it on the side with fewer branches. The same input gives the same result.
- `color` accepts only about eight set names (`red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `gray`). The actual color values are set by the screen to fit light and dark themes. A node with no color follows the color of the branch above it, and if a first-level branch has no color, colors rotate in the order branches are placed.
- Collapsing and expanding, zoom and pan, and the currently picked node are screen state and are not stored (999 section 3.2).
- Links are hard references. When a node is deleted, the links touching that node and the nodes below it are deleted in the same request, and the count is written in the summary. Unlike stickers, a link has no meaning without both ends.
- Stickers are the same as in the tree ([tree.md](tree.md) sections 3 and 4). The body is the core memo (999 section 2.1), and the `memo` of `sticker.add` takes a memo id from the memo box (`memo3`) or the temporary name of a memo made with `core.memo.add` in the same request. The same memo can be attached to different nodes but not twice to the same node. Stickers are soft references, so they remain after a node is deleted and point to the deleted node, and are moved with `sticker.attach` or detached with `sticker.remove`. Detaching leaves the memo in the memo box. Stickers of deleted memos are not drawn on the screen.
- Only one link is allowed between the same two nodes. The direction is `from` to `to`, and the screen always draws a small arrow on the `to` side.

The operations are as follows.

| Operation | Input | What it does |
| --- | --- | --- |
| `node.add` | `parent`, `after`, `title`, `side`, `color` | Makes a node. Without `parent` it is the central topic |
| `node.update` | `node`, `title`, `color` | Changes the name or color. Only the fields given change |
| `node.move` | `node`, `parent`, `after`, `side` | Moves it under another branch, within the same branch, or to the opposite side |
| `node.remove` | `node` | Deletes the node, everything below it, and the links touching them. The central topic cannot be deleted |
| `link.add` | `from`, `to`, `label` | Joins two nodes |
| `link.update` | `link`, `label` | Changes the link name |
| `link.remove` | `link` | Deletes the link |
| `sticker.add` | `memo`, `node` | Puts a sticker on a node. Attaches an existing memo, or makes a new memo in the same request and attaches it |
| `sticker.attach` | `sticker`, `node` | Moves a sticker to another node |
| `sticker.remove` | `sticker` | Detaches a sticker. The memo stays in the memo box |

The text the AI reads is the same indented list as the tree with side and color added. Stickers on a node are written under it as `스티커 (st1): 메모 memo3` (sticker (st1): memo memo3), and at the end come the list of links and the stickers left on deleted nodes. The scope of a narrowed read takes the ids of nodes and links between nodes, and they can be mixed. For a node it reads that node and everything below, the names of the nodes above it up to the center, and the links touching them and the stickers attached. For a link it reads its name and the names of the two end nodes (rawdev 2026-12-12, so that core links can point at it).

```text
가운데 (n1) 새 소설의 세계
- (n2) [오른쪽, blue] 인물
  - (n5) 주인공
  - (n6) 적대자
- (n3) [왼쪽, green] 장소
  - (n7) 항구 도시
연결선
- (ln1) n6 적대자 -> n7 항구 도시: 지배한다
```

## 5. Why positions are not stored (proposal)

Some mind map tools let a person drag branches anywhere. We propose that the first version only does automatic layout.

- The AI cannot read meaning from coordinates. Where a branch sits means something only to the person, and the text the AI reads only says "under which branch, which position, which side". Not making fields where the person and the AI see different things fits the purpose of AIC (999 section 1, do not create situations that lead to misunderstanding).
- If positions are stored, every small drag of a branch piles up changes in history, and every time the AI adds a branch it must compute coordinates that do not overlap. There would also be conflicts where the AI's additions disturb a layout the person placed by hand.
- What the person wants to set that carries meaning is order and side. These two are stored and changed by dragging.

## 6. Screen (proposal)

The screen is drawn in SVG. The central topic is in the middle, first-level branches sit on both sides according to `side`, and lower branches extend outward. Branch lines are colored curves, and links are drawn as dotted lines with names.

What the person does is as follows. Everything is sent as the operations of section 4.

| What the person does | How | Operation sent |
| --- | --- | --- |
| Pick a node | Click. Click with Ctrl or Shift held to pick several | None (screen state) |
| Rename | Double-click or F2 | `node.update` |
| Add a child node | After picking, Tab, or the `+` beside the node | `node.add` |
| Add a sibling node | After picking, Enter | `node.add` (after is the picked node) |
| Move | Drag a node onto another node to put it under it, between siblings to put it in that order, or to the other side of the center to move it to that side | `node.move` |
| Delete | After picking, Delete. If there are child nodes or links, the count is shown and a second press is required | `node.remove` |
| Change color | After picking, the eight color boxes of the tool that appears at the top left | `node.update` |
| Draw a link | After picking, click `Link` and then click another node. A field for the name opens | `link.add` |
| Edit or delete a link | Click the link to rename or delete it | `link.update`, `link.remove` |
| Attach a sticker | Pick a node, write text in `+ Sticker` in the side panel and save. Or pick a memo from the memo box list | `core.memo.add` and `sticker.add` in one request, or `sticker.add` |
| Edit sticker text | `Edit` on the sticker in the side panel | `core.memo.update` |
| Move or detach a sticker | Click the sticker's `Move`, then click the node to attach it to. `Detach` | `sticker.attach`, `sticker.remove` |
| Collapse and expand | The small circle beside a node. A collapsed spot shows the number of child nodes | None (screen state) |
| Change the view | Drag an empty area to move and use the wheel to zoom. The `Fit all` button | None (screen state) |
| Point and talk | Pick nodes or links, write a message in the side panel and send it (section 7) | `shareSelection` |
| Save to a file | `Save as SVG`, `Save as PNG` | `saveOutput` |
| Pick only | Tell the host every time the pick changes (section 11) | `setPick` |

- A node with stickers shows a small green mark with the memo count at its top right. Drawing memo text on the picture would weaken the advantage of seeing it as one page, so the text shows under "Stickers" in the side panel when the node is picked. Stickers are collapsed to show only the first three lines and expand on click. Stickers left on deleted nodes show separately under "Stickers of deleted nodes" in the side panel and are moved or detached there.
- In a read-only view (`capabilities().edit` is false) and when it is not the editing instance, editing tools are hidden and only viewing, collapsing and zooming remain.
- Changes by other participants not yet merged are drawn with `withOthers`, and newly created nodes get a small mark. If there is a conflict, choice buttons are placed at the top (the same as the starter template).
- If a `change` arrives while a name is being typed, the typed text and cursor are kept, and redrawing is delayed during dragging (plugin-guide section 4.7).
- In a narrow panel like the host's view tab, it is first drawn scaled down so the whole picture shows.

## 7. Pointing and talking (proposal)

It uses selection sending. The mind map is a screen where you look at the picture and say "here", so the place pointed to must reach the AI as is. In the current core, when the person sends a selection and message, the AI is woken with `aic watch` (032 section 3.4), and when the AI reads, it is described in the same state as the person's screen (032 section 30 item 3). So even if the person points to a node they just made, the AI reads that node.

- The selection format is `aic.mindmap/selection-1`, and its content is `{ format, rev, nodes: [id], links: [id], collapsed: [id] }`. `records` holds the ids of the picked nodes and links. Sending with nothing picked is a message about the whole picture.
- The roles follow the common rules: places to change (`change`) and places to refer to (`reference`).
- For each picked node, `describeSelection` writes the path from the center to that node (`새 소설의 세계 > 인물 > 적대자`, world of the new novel > characters > antagonist), the number of child nodes and the names of the nodes right below, the links touching it, and the ids and memo ids of attached stickers. If a link is picked, it writes the two ends and the name. Things deleted in the meantime are reported as `gone`. A node picked while the person had it collapsed is written as "it was collapsed on the person's screen", so the AI knows the person spoke without seeing the nodes below.
- Re-measured values (`reportMeasurement`) are not used. The mind map has no values that can only be known by measuring on the screen after an edit.

## 8. Output file (proposal)

`renderOutput` makes the whole current picture into one SVG file. The output formats the core accepts are currently two, `html` and `svg`. So that the layout drawn on the screen and the layout in the file are the same, the layout computation (node positions and lines) is one function on the logic side, and its result is passed to the screen as the `json` of `project`. The SVG plugin uses the same method. Collapsed branches are all drawn expanded in the file, because the logic does not know screen state. Stickers are not put in the file. Their text is in core memos, which the logic cannot read. Text width cannot be measured inside the logic the way a browser does, so it is estimated by character count, computing only the width difference between Korean and English.

With `format: "html"`, `renderOutput` makes one HTML file instead (2026-12-05). The file holds the still picture drawn by the same function as the SVG file, the layout data (names, parents, sides, colors and connecting lines) in a JSON data block, and one fixed viewer script that the build makes from `src/layout.js` and `src/viewer.js`. Opened alone in a browser, from a disk, an e-mail attachment or without the internet, it starts fully unfolded and looks the same as the SVG file, and whoever opens it zooms, moves and folds branches with the same layout calculation as the screen. The text of the work goes only into the title, the still picture (written as XML characters) and the data block (with `<`, `>`, `&`, U+2028 and U+2029 written as `\u` escapes), never into the script. A Content-Security-Policy meta tag allows only that script by its sha256. The build computes the hash, because the logic runs in QuickJS without a hash function. The file has no outside address. The html format takes no view: a playback sequence and a transparent background stay with svg.

With `renderPart(state, { revision, instance })` the same viewer part (the still picture, the data block and the fixed script, all branches unfolded) goes into an HTML design page that holds other screens of the work (html-design.md section 17, 2026-12-05). A page with two maps holds the script once. An empty map is refused with `INVALID_STATE`.

Exporting as indented text (a markdown list) is not in the first version, because the core's output formats have no text format. The AI can write the list it read with `read_concept` into the conversation as is. Result generation (`prepareGeneration`) is not done.

## 9. What rawdev decides

1. **Package id and name.** Proposes `aic.mindmap`, screen name "마인드맵" (mind map), folder `packages/plugin-mindmap`.
2. **How it stays separate from the tree.** Proposes making a new plugin as in section 3, keeping the node shape and operation names that overlap with the tree the same. The other option is adding a picture view to the tree plugin, which is not recommended because the sticker screen and picture operations would mix on one screen.
3. **Positions.** Proposes only automatic layout as in section 5, storing only order and side. If placing branches anywhere is truly needed, position fields must be added.
4. **Stickers (memos).** (Changed the same day, section 1) Proposes not having stickers in the first version. Sorting memos by attaching them to nodes is already the tree's job, and drawing memo text on the picture weakens the advantage of seeing it as one page. If they are added, the idea is to draw only an `N memos` mark beside the node and show the text in the side panel on click.
5. **Links.** Proposes putting named links that join any two nodes in the first version, as in section 4. It is the clearest difference from the tree. Without it, the first version becomes "a tree shown as a picture".
6. **Node content.** Proposes only name, color and side. No short description text under nodes, no icons, no pictures. Descriptions are written as memos (the same idea as the tree).
7. **Number of central topics.** Proposes only one. No floating topics not connected to the center.
8. **Pointing and talking, and output.** Proposes putting the selection sending of section 7 and the SVG saving of section 8 in the first version. Both work with the current core contract, and nothing in the core needs to change.
9. **Built-in sample.** Proposes not including one and starting from an empty screen. Unlike HTML design or SVG pictures, a mind map starts with a single line of topic.

## 10. Build order and tests

1. Logic (`src/logic.ts`, layout computation `src/layout.ts`) and `src/logic.test.ts`: one center, determinism of automatic side choice, moving and rejecting cycles, links touching a node deleted with it, rejecting a link between the same two nodes, color name check, narrowed reading, selection description (path, deleted items, picked while collapsed), SVG output coming from the same layout function as the screen.
2. Screen (`ui/index.html`) and `src/screen.test.ts`: notice of the drawn basis, adding with keyboard and buttons, renaming, drag to move, drawing links, hiding tools in read only, the content of selection sending.
3. Checks with the real core and a headless browser (`check/core.check.mjs`, `check/screen.check.mjs`): making a work, AI operations and person operations, whether `read_selection` describes a sent selection in the same state as the person's screen, SVG saving.
4. Full `npm test`, one line each in `docs/ko/plugins/README.md` and the repository README, and in 999 only what rawdev decided.

The core (`packages/core`, `packages/protocol`, `packages/host-ui`) is not changed. If something needs changing there, it is sent to the core session.

## 11. What was decided and checked during implementation (2026-11-18)

- **The layout computation is one file.** `src/layout.js` computes the layout in plain JavaScript without types, and the logic (SVG file) and the screen use the same text. The screen cannot load other files (CSP), so `build.mjs` puts that text between the marks in `ui/index.html`, and a test checks that the two are the same. Collapsed nodes, which only the screen knows, are passed to the layout function as a list.
- **Text width is estimated.** Text cannot be measured inside the logic, so Korean and Chinese characters are counted as wide as the font size, and English letters and digits narrower. Long names are split by word into up to six lines. A check script verifies that text does not overflow the box in a real browser.
- **First-level branches without a color rotate colors in the order they are placed.** Child nodes without a color follow the color of the branch above. These colors are computed by the screen and the file, and the record keeps only colors given by a person or the AI.
- **Without a side, a branch goes on the side with fewer branches.** If equal, the right. Branches made by earlier operations in the same request are counted too.
- **Giving only `side` to `node.move` keeps the order and changes only the side.** This input is not in the tree's `node.move`, and without `parent` the current parent is used.
- **Line breaks and repeated spaces in names are reduced to one space.** Names go up to 200 characters and link names up to 100.
- **Links touching nodes under a collapsed spot are drawn to the nearest visible node above.**
- **The screen detects double clicks itself.** The first click redraws the picture and changes the elements, so it does not rely on the browser's double-click event but checks whether the same thing was clicked again within 0.4 seconds.
- **A detailed manual is included.** docs/manual.md lists every feature of the screen with what a person does and the AI's operation side by side, and covers the form of the text the AI reads, operation examples, the order of working together, things to ask first and common sticking points. The manual field of the manifest points to it, and it passed the aic plugin pack check (rawdev's decision on two levels of plugin description, 037, 2026-11-18).
- **One sample is included.** samples/book-club.json is an export with aic export-sample of a work using the mind map on a separately started real core (preparing a neighborhood book club, 7 revisions). The AI side used real MCP tools, and the person side clicked the real host screen (pointing and talking, adding nodes with the keyboard, attaching stickers, moving a branch to the opposite side). rawdev said "you try it", so the AI also played the person's role, and that fact is written in the sample's introduction (2026-11-18).
- **The core was not changed.** Selection sending, SVG output and stickers (soft references to memos) all work with the current core contract. `aic.mindmap` was added to the list of bundled plugins in `packages/cli/src/cli.test.ts`.

What was checked is as follows.

- `src/logic.test.ts` (13): one central topic, automatic side choice, name and color, moving and rejecting cycles, deleting with links, AI reading and narrowed reading, layout (both sides, no overlap, collapsing, determinism), whether the layout text in the screen file is the same, selection description, SVG output, stickers (with a new memo, an existing memo, twice on the same node rejected, a missing memo rejected by the core, remaining after a node is deleted, the warning when deleting a memo that has stickers), people and AI editing together.
- `src/screen.test.ts` (18, with pick-only reporting, PNG saving and the simple screen added): notice of the drawn basis, starting from an empty screen, adding, renaming and keyboard, drag to move, links, deleting, color and side, collapsing and selection sending, SVG saving, read only, changes by other participants, double click, stickers (attaching, picking from the memo box, editing, moving, detaching, stickers of deleted nodes, stickers of deleted memos).
- We confirmed that removing each of five logic rules one at a time (links touched on delete, side choice, the same link in the opposite direction, picked while collapsed, special characters in SVG text) makes a test fail.
- `check/core.check.mjs`: runs the real core and the host screen with headless Edge and checks eleven steps (with `read_selection` reading pick-only, PNG saving and the simple screen added) (not in npm test). Writing the central topic on an empty screen, connecting with the keyboard, the AI's branches and links appearing on the person's screen, `read_selection` describing the current picture even before the AI merges when the person points to a node they just made and sends it, drag to move, attaching and editing stickers, collapsing, SVG saving (the downloaded file equals the stored bytes).

What was added after the core made the shared calls is as follows (032 section 30 items 10 and 11, plugin-guide section 4.4, rawdev 2026-11-18).

- Pick only: on every redraw, the screen checks whether the pick or the basis changed, and if so calls `setPick({ base, payload, records })`. The content is the same `aic.mindmap/selection-1` as the sent selection. When the pick is gone, it sends `null`. It does not wait for an answer. It calls only when `capabilities().conceptPick` is true and this is the screen being edited now. When a sent selection succeeds the core clears it, so it is not cleared separately.
- PNG saving: if `capabilities().output` has `png`, a `Save as PNG` button shows and calls `saveOutput({ base, format: 'png', size: 2048 })`. The core makes the picture by rendering the SVG output, and the background is transparent. No size picker was added.
- `check/core.check.mjs` sends CDP's `Browser.close` first when it ends. On Windows, kill alone left Edge running, and the next run attached to the old browser on the same port.

What was simplified on the screen is as follows (rawdev 2026-11-24, "keep the screen as simple as possible", the core screen is 032 section 34). No feature was removed; only how things show changed.

- The side panel (conflicts, stickers, pointing and talking) starts hidden and opens with an icon at the top right. It opens as an overlay on the picture rather than beside it, so opening and closing it does not change the picture's size or view. It opens by itself when a new conflict appears.
- The name and tools of the picked item were taken out of the side panel and float small at the top left of the picture. At first we tried opening the side panel when a node is picked, but the panel opened on every click and covered the picture, so only the tools float. When nothing is picked, nothing floats.
- Tool buttons (rename, child node, sibling node, link, change side, delete) are icons instead of text, with names in `title` and `aria-label`. Clicking delete once turns it into a text button "Delete?" that asks again. A `Show stickers` icon that opens the side panel and a `Talk to the AI` icon that opens the side panel and focuses the message field were added.
- How to use the keyboard and mouse, which used to be always written under the picked item, now shows only when the question mark icon at the top is clicked.
- The top row is one row of icons. SVG and PNG saving are under one save icon, and clicking it chooses the format. Only one collapsed panel opens at a time, and it closes on a click on the picture or Esc.
- What must be seen at a glance is not hidden (rawdev 2026-11-24, "the key is to keep it simple but show the needed information. Information that must be seen at a glance must be shown"). The name and place of the picked item, the sticker count of nodes, the marks for other participants' changes, and "view only" always show on the picture and the top row. When the side panel is closed and it holds something the person must deal with (conflicts, stickers left on deleted nodes), a button with counts like "1 conflict, 2 stickers of deleted nodes" shows on the top row, and clicking it opens the side panel.
- The rule that put the side panel below the picture on narrow screens was removed. The side panel opens as an overlay, so it is not needed.
- If `Fit all` is clicked with the side panel open, some nodes may be hidden under the side panel. They show when the panel is closed.

All guidance text was moved to English in 0.1.3 (rawdev 2026-11-25, "Set it down that all guidance text must be in English when making plugins. We will run the sharing site in English", "make all prompts English too", "make the title English as well"). What was moved: the manifest title (Mind Map), the sample's name and description, the manual, the AI guidance and operation descriptions of `describe()`, the summaries, rejections and check sentences the logic produces, the labels in the text the AI reads, the selection description, and the screen text and aria-labels. Behavior, operation names, id forms and dataVersion stay the same. A sentence telling the AI to write names and memo text in the language the person uses was added to the AI guidance, so the English guidance does not read as if it also sets the language of the content. What stayed in Korean: the records inside the sample file (`samples/book-club.json`), the content and names of tests, source comments, the README, and places in the manual that quote text from the core and host screens (`[설명서]`, "화면에서 지금 고른 것(보내지 않음)", with the English meaning added in parentheses).

What is left is as follows.

- Links are gentle curves that join two nodes almost straight, so they can pass over other nodes in between. No routing computation was added.
- Deleting or moving several nodes at once, picking several by dragging an area, and moving between nodes with arrow keys were not added.
- Whether an AI works from the guidance alone in a real AI chat window (plugin-guide section 7.6) has not been tried yet.

## 12. Moving data (2026-12-06, core exchange step 2)

The core moves data between screens with export_data and import_data (`draft_plugin_exchange.md`, plugin guide section 3.12). The mind map gives a tree and takes a tree or a list. The import calls the operations `node.add`, `node.update`, `node.move`, `node.remove`, `link.add`, `link.update` and `sticker.add` one after another, as a plan does, so names, colors, sides, stickers and links are checked the same way as when the AI sends those operations.

- **What it gives.** A tree whose root is the center topic. Each node has `title`, `color` (only when set), `side` (only on branches directly under the center topic) and `stickers` (memo ids, only when there are some). Beside the tree, `links` holds the connecting lines whose two ends are both exported. With `records` or a sent selection, each picked node goes with everything under it, and a picked node under another picked node is part of the outer one. `notIncluded` lists playback sequences, recordings, stickers left on deleted nodes and connecting lines with one end outside, each only when there are some.
- **What it takes.** A tree with `title` (required), `color` (one of the map's colors), `side` and `stickers`, with `links` beside it; or a list with `title`. Places: `append` (under the center topic), `under` (under the node in `at`) and `replace` (tree only: removes every branch under the center topic and keeps the center topic and its name). An empty map takes a tree with one root and makes that root the center topic; it refuses several roots and a list.
- **Stickers and sides.** Stickers are attached only with `options.keepStickers`; otherwise they are listed in `dropped`. `side` is used only for a node placed directly under the center topic and is left out elsewhere.
- **Links.** A link is drawn when both ends were imported now or before from the same screen; the others are counted in `dropped`. A link the operation refuses (the same node at both ends, a name over 100 characters) is also counted in `dropped` and does not stop the import.
- **Importing again.** An item imported before from the same screen (`ctx.imported`) updates its node (the name, and the color when the data has one) instead of adding a new node. With `append` and `under` the node stays where it is; with `replace` it moves to where the data puts it. A link that already joins the same two nodes is renamed instead of drawn again, and a memo already on the node is not attached twice.
- **Refusals.** A refusal by a node operation (a name over 200 characters) refuses the whole import, with the item id in front, for example `Item n7: A name can be up to 200 characters`.
- **Speed.** Adding a child sorted all its siblings, so a list of 1000 items under the center topic took about 7.5 s in the runner, over its 2 s limit. `childrenOf` now makes each sort key once and skips the sort when the siblings are already in order, and `autoSide` counts without sorting. That brought it to about 1.3 s, which still went over the limit when all test suites ran at once (2.2 s). So the import's state (`stepper`) now carries two tables that it updates with every change: the records of each type, in the same order as a full scan (`TYPED`), and the children of each parent in sibling order with the number of left branches (`KIDS`). With them, `all`, `childrenOf` and `autoSide` do not scan every record when a node is added, moved or removed. States from the core have no tables and are scanned as before. The same import now takes about 0.2 s alone, and 1000 more items into a map that already has 1000 nodes take about 0.4 s (3.6 s before). The changes are the same as before: a test sends the same operations one at a time to `plan`, which scans, and compares the changes.
- **Checks.** `src/exchange.test.ts` (12 tests): the declaration; the exported tree and its scopes; the order of a sibling moved to the front (it fails when the sort is always skipped); an import into an empty map with preview; importing again with `keepStickers`; `under` and `replace` with nodes imported before; a list from another screen with `map` and a tree from the tree screen; links and sides; refusals; 1000 items within the runner's default limits, then `validate`, and 1000 more into the map with 1000 nodes (it fails without the tables); the import's changes against the same operations sent one at a time to `plan` (a tree with sides, colors and a memo given twice, and `replace` with moved nodes and links).

## 13. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of the mind map with `show_on_screen`, the screen paints them in the AI highlight color (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`.

- **What it paints.** A node gets a tinted background and a ring around it; a link gets its line and arrow painted. Showing a sticker paints the node it is on. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick is not touched, so both can show at once.
- **Bringing it into view.** Folded branches above the place are opened. A link uses its two end nodes for the view. Without `zoom` the scale stays; if the place already shows fully inside the edge margin (40 pixels) nothing moves, otherwise the place is moved to the center. With `zoom` the view zooms to fit the place. The shared module caps it at 4x, but this screen's largest scale is 3x, so it stops at 3x.
- **When it clears.** It clears when the person clicks an empty spot or a node or link that is not painted. Clicking a painted node keeps it, and so does dragging the view or a node. A `show-clear` (the person closed the band) and the next `show` also clear it. When the person clears it with a click, the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Time alone does not clear it.
- **Records the screen does not know yet.** A node the screen has not read yet has nothing to paint. The screen opens and moves to it after it reads the next change.
- **Recording.** While recording, the moved view is recorded as if the person moved it. Opened branches are not recorded, as with `focus`.
- **Checks.** Two tests in `src/screen.test.ts`: opening folded branches; painting nodes and links; `zoom` stopping at 3x and the scale staying without `zoom`; the person's pick and the work staying the same; ignoring the same id; clicking elsewhere versus clicking a shown node or dragging the view; a node not known yet.
