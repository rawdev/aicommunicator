# Flowchart plugin design (aic.flowchart)

> English translation of [the Korean original](../../ko/plugins/flowchart.md). The Korean file is the source.

2026-12-01, organized by Opus. rawdev asked, "make a flowchart plugin". The folder is `packages/plugin-flowchart`, the id is `aic.flowchart` (999 section 4.2, an official plugin made by rawdev), the screen name is "Flowchart", and it starts at 0.1.0. The plugins whose shape it follows are [mind map](mindmap.md) (nodes and links, with automatic layout in one `src/layout.js` that `build.mjs` puts into the screen) and [code viewer](code-viewer.md) (not limited to a fixed list, with unknown names shown in a default form). The rules follow `packages/cli/plugin-guide.md`. rawdev's answers to the questions in section 9 are written in section 1.

## 1. What rawdev decided

All four items of section 9 were decided as proposed (rawdev 2026-12-01, chose the recommendation for all four questions). The "proposals" in sections 3 to 8 below are settled by this decision.

- It accepts Mermaid flowchart text (`flow.mermaid`) and also exports it with the range `mermaid`. Small operations are kept too.
- People only view, pick, point and talk to the AI, change the direction, and save SVG and PNG on the screen. The AI makes the content.
- Groups (subgraph, swimlanes) are not in the first version. `subgraph` lines in received text are skipped and reported in the summary.
- Four directions are accepted, `TB`, `BT`, `LR` and `RL`, and the initial one is top to bottom (`TB`).
- Recording and a picture that plays by itself are added (rawdev 2026-12-02, "add a recording feature"). What was decided and built is in section 12.

## 2. What the screen does

It is a screen where people and AI look together at a flowchart that draws the flow of work or a program with boxes and arrows. The AI writes the flow, the screen lays it out and draws it automatically, and the person picks boxes or arrows in the picture and says things like "where does it go if this fails?" or "split this decision in two". In line with the role of AIC plugins (showing, and sharing what the person picked with the AI, rawdev 2026-11-25), making the content is the AI's job, and the screen does not limit things to a fixed list.

It differs from the mind map as follows.

| | Mind map (`aic.mindmap`) | Flowchart (proposal) |
| --- | --- | --- |
| Skeleton | A tree branching from one central topic | Arrows from any node to any node. They split, join again and loop back (repetition) |
| Node | Name, color, side | Kind (start/end, process, decision, input/output ...) and text. The kind sets the shape |
| Layout | From the center to both sides | Layered layout (top to bottom, or left to right) |
| Links | Supporting lines besides containment | Arrows are the skeleton. Arrows leaving a decision have names like `yes` and `no` |
| How the AI writes | Node operations | Node operations, and putting in Mermaid flowchart text at once (proposal, section 9) |

## 3. Records (proposal)

| record | id prefix | Content |
| --- | --- | --- |
| chart | `chart` | One per work. `title` (can be empty), `direction` (one of `TB`, `BT`, `LR`, `RL`, initially `TB`) |
| node | `n` | `key` (a short name unique within the work, the same as the Mermaid node name), `kind` (kind name), `label` (text shown in the box) |
| edge | `e` | `from`, `to` (node ids), `label` (can be empty), `line` (one of `solid`, `dotted`, `thick`, initially `solid`) |

- **Kinds are not limited to a fixed list.** A short name (lowercase letters, digits, `-`, 30 characters or less) is accepted. Kinds the screen knows are drawn in their shape, and unknown kinds are drawn as a process box with the kind name written small at the top left (the same idea as languages in the code viewer). The known kinds and shapes are as follows.

  | kind | Shape | Common alternative names (changed when saved) |
  | --- | --- | --- |
  | `start` | Rounded bar (terminal) | `begin` |
  | `end` | Rounded bar (terminal) | `stop`, `finish` |
  | `process` | Rectangle | `step`, `action`, `task` |
  | `decision` | Diamond | `if`, `condition`, `choice` |
  | `io` | Parallelogram | `input`, `output`, `inout` |
  | `subprocess` | Rectangle with vertical lines on both sides | `subroutine`, `call`, `predefined` |
  | `database` | Cylinder | `db`, `storage`, `data` |
  | `document` | Rectangle with a wavy bottom | `doc`, `report` |
  | `manual` | Rectangle with a slanted top (manual input) | `manual-input` |
  | `connector` | Small circle | `circle`, `junction` |
  | `note` | Rectangle with a folded corner, dotted link | `comment` |

- `key` is the name by which the AI recognizes the same node when it puts Mermaid text in again. If it is not given in `node.add`, it is set the same as the record id. It is 40 characters or less of English letters, digits, `_` and `-`, and unique within the work.
- `label` is 500 characters or less and keeps line breaks (shown as several lines in the box). The language of the text is the language the person uses.
- Node positions are not stored. The reason is the same as for the mind map (the AI cannot read meaning from coordinates, and the AI's additions would disturb positions a person set). The layout is decided only by the order and direction of nodes and arrows.
- Arrows are hard references. When a node is deleted, the arrows touching it are deleted in the same request, and the count is written in the summary. Several arrows can be between the same two nodes (two branches with different names).
- The arrowhead is always drawn on the `to` side. Lines without heads and double heads are not in the first version.

## 4. Operations (proposal)

| Operation | Input | What it does |
| --- | --- | --- |
| `chart.update` | `title`, `direction` | Changes the title or direction. Only the fields given change |
| `node.add` | `kind`, `label`, `key` | Makes a node. Without `kind` it is `process` |
| `node.update` | `node`, `kind`, `label`, `key` | Changes only the fields given |
| `node.remove` | `node` | Deletes the node and the arrows touching it |
| `edge.add` | `from`, `to`, `label`, `line` | Draws an arrow. `from` and `to` take a node id or a `key` |
| `edge.update` | `edge`, `label`, `line`, `from`, `to` | Changes only the fields given |
| `edge.remove` | `edge` | Deletes the arrow |
| `flow.mermaid` | `text`, `mode` | Puts in Mermaid flowchart text (sections 5 and 9) |

Nodes made by an earlier operation in the same request are pointed to by later operations with a `key` or a temporary name (the same method as other plugins). The order of nodes is the order they were made, and the layout uses this order only to break ties.

## 5. Receiving and exporting Mermaid text (proposal, decided in section 9)

The AI writes Mermaid flowchart text well. One chunk of text is easier for the AI and harder to get wrong than dozens of operations adding nodes one by one. So the `flow.mermaid` operation reads Mermaid text and turns it into records.

- Accepted grammar (where 글 stands for the text): first line `flowchart TB` (or `graph TD`, `LR`, `RL`, `BT`), node shapes `A[글]` (process), `A(글)` (process, rounded corners), `A([글])` (start or end, start if no arrow comes in), `A{글}` (decision), `A[/글/]`, `A[\글\]` (io), `A[[글]]` (subprocess), `A[(글)]` (database), `A((글))` (connector), `A>글]` (note), arrows `-->`, `---`, `-.->`, `==>`, names `-->|글|`, `-- 글 -->`, chaining on one line `A --> B --> C`, linking several with `&`, quoted text `A["글 (괄호)"]` (text with parentheses), and `%%` comments.
- The new syntax that names the shape directly, like `A@{ shape: diamond, label: "글" }`, is also accepted and turned into `kind`. An unknown shape name becomes the `kind` as is (not blocked).
- Lines that are not accepted (`classDef`, `style`, `click`, `linkStyle`, `subgraph` and so on) are skipped and written in the summary as "N lines not read (kinds)". They are not rejected.
- If `mode` is `replace` (the default), the text becomes the whole work. Here nodes with the same `key` keep their record id and only their content changes, so the id of a node the person pointed to carries on. Nodes and arrows not in the text are deleted. Arrows carry their ids by matching `from`, `to` and the order between the same two nodes. If `mode` is `merge`, nothing is deleted; it only adds and changes.
- If there is a syntax error, it is rejected with the line number and reason. If even one line is wrong, nothing changes.
- Reading with the range `mermaid` gives the current work as Mermaid text (node names are `key`). The AI can edit it and put it in again.

## 6. Text the AI reads (proposal)

Reading without a range gives the following. For each node, its incoming and outgoing arrows are written together so the flow is easy to follow.

```text
Flowchart "Password reset" (top to bottom), 6 nodes, 6 edges
Nodes
- (n1) start [start] Start
- (n2) ask [io] Enter email
- (n3) found [decision] Account exists?
  -> (e3) n4 send: yes
  -> (e4) n5 fail: no
...
Edges
- (e1) n1 start -> n2 ask
- (e3) n3 found -> n4 send: yes
```

- Giving a node id as the range gives only that node, the nodes right before and after it, and the arrows touching it.
- The range `mermaid` is the Mermaid text of section 5.
- The check (`check`) does not block; it only reports: no start node, nodes not reached from anywhere, decisions without outgoing arrows, decisions with two or more unnamed outgoing arrows, and flows that do not reach an end. The AI reads it and decides whether to fix.
- aiGuide is written in English. It tells the AI to write everything at once with Mermaid, to use small operations when editing, and to write node text in the language the person uses.

## 7. Automatic layout (proposal)

The layout computation is one file, `src/layout.js`, and the logic (SVG file output) and the screen use the same text. Like the mind map, `build.mjs` puts it between `// layout:begin` and `// layout:end`, and a test checks they are the same. The same input gives the same result.

1. **Find arrows that loop back.** From the start node (`start`, or if none a node with no incoming arrow, or if none the first node), go depth first in creation order, find arrows that make a cycle, and treat them as reversed for layout only.
2. **Split into layers.** Layers are set by the longest path. The start is the first layer.
3. **Split long arrows.** Arrows that cross two or more layers get an invisible point in each layer.
4. **Order within a layer.** Sort a few times by the average position in the layers above and below to reduce crossings. Ties go by creation order.
5. **Coordinates.** Box size is estimated from the number of characters (the same method as the mind map: Korean characters as wide as the font size, English narrower). The gap between layers leaves room for arrow names.
6. **Lines.** Polylines through the invisible points are drawn smoothly. Arrows that loop back are drawn going around the side and up. Arrows leaving a decision leave from a vertex of the diamond.
7. **Direction.** The computation is top to bottom, and `LR`, `BT` and `RL` are obtained by rotating or flipping coordinates. Box sizes are swapped to fit the direction and put in again.

## 8. Screen (proposal, decided in section 9)

The screen is drawn in SVG. The picture uses the whole screen, and the tools are in a single row of icons at the top right (rawdev 2026-11-24, simple screen).

- Viewing: drag an empty area to move and use the wheel to zoom. A `Fit all` icon. At first it is drawn scaled down so the whole chart shows.
- Picking: click a box or arrow. Ctrl or Shift for several. Clicking an empty area clears it. When the pick changes, the host is told with `setPick` (the same conditions as the mind map).
- Pointing and talking: clicking the speech icon opens an overlay panel where the message is written and sent with `shareSelection`. The selection format is `aic.flowchart/selection-1` and its content is `{ format, nodes: [id], edges: [id] }`. `describeSelection` writes the kind and text of picked nodes, their incoming and outgoing arrows, and the two ends and name of picked arrows. Things deleted in the meantime are reported as `gone`.
- Changing direction: one icon toggles between top to bottom and left to right (`chart.update`). What the person changed is visible to the AI.
- Saving: clicking the save icon chooses SVG or PNG (`saveOutput`, the core makes the PNG).
- Changes by other participants not yet merged are drawn with `withOthers`, and newly created boxes get a small mark. In the read-only view, changing direction is hidden.
- An empty work shows one line, "Ask the AI to draw a flowchart", in the center.
- Screen text is English.

There is no feature for a person to add boxes, connect them or edit text on the screen (section 1). They pick the place they want changed and tell the AI.

## 9. What rawdev decides

1. **Mermaid text.** Proposed to accept it as in section 5 (`flow.mermaid`) and also export it with the range `mermaid`. It is the format the AI writes most easily, and node ids carry on through `key`, so places the person pointed to do not disappear.
2. **People editing on the screen.** Proposed that the first version has only viewing, picking, pointing and talking, changing direction and saving, and that the AI makes the content (the principle that a plugin only shows and shares). Other options are adding only text editing and deleting, or having everything like the mind map, including adding, connecting and dragging.
3. **Groups (Mermaid's subgraph, swimlanes).** Proposed not to have them in the first version and to skip `subgraph` lines in received text. Adding groups greatly increases the layout computation.
4. **Direction.** Proposed to accept all four directions (`TB`, `BT`, `LR`, `RL`) and start top to bottom. The computation is one, and only needs rotating.

## 10. Build order and tests

1. Logic `src/logic.ts`, layout `src/layout.js` (+ `layout.d.ts`), Mermaid reading and writing `src/mermaid.ts`, `src/logic.test.ts`: operations and rejections, kind name changes and unknown kinds, arrows deleted when a node is deleted, receiving Mermaid (shapes, arrows, names, chaining, `&`, quotes, comments, lines not read, syntax errors changing nothing, ids carried by `key` in `replace`, `merge`), putting exported text back in gives the same work, AI reading and narrowed reading, the check, layout (cycles, long arrows, determinism, four directions, boxes not overlapping), the layout text in the screen file being the same, selection description, SVG output.
2. Screen `ui/index.html` and `src/screen.test.ts`: notice of the drawn basis, empty screen, picking and `setPick`, the content of sending a selection, changing direction, saving, read only, changes by other participants.
3. Checks with the real core and headless Edge, `check/core.check.mjs` (not in npm test).
4. `docs/manual.md` (English), manifest, README, the list in `packages/cli/src/cli.test.ts`, `scripts/measure-switch.mjs`, the repository `README.md`, and one row in the `README.md` table of this folder.

The core (`packages/core`, `packages/protocol`, `packages/host-ui`) is not changed.

## 11. What was decided and checked during implementation (2026-12-01)

Implemented as `packages/plugin-flowchart` (aic.flowchart 0.1.0) (Opus). It follows section 1 and sections 3 to 8 as written, and details not in the design were decided as below, following the ways of the mind map and the code viewer.

- **File layout.** In addition to the logic `src/logic.ts`, Mermaid reading and writing `src/mermaid.ts`, and layout `src/layout.js` (types in `layout.d.ts`), the rules and limits for keys and text are in `src/rules.ts`, shared by the logic and the Mermaid reader.
- **The kind name table is also in the layout file.** The known kinds (`FC_KINDS`), the table of common alternative names (`FC_ALIASES`), box sizes and shapes, and layer layout are in one `src/layout.js`, and like the mind map `build.mjs` puts what is between `// layout:begin` and `// layout:end` into the screen. So, like the code viewer, the name table exists as the same text in the logic and the screen, and a test checks that the text in the screen file is the same.
- **The chart record is created when the work is made.** `initialize` makes `chart1` (no title, top to bottom). If it is missing, `chart.update` and `flow.mermaid` also make a new one.
- **Mermaid shape names were added to the alias table.** On top of the names in the design table, shape names such as `diamond`, `cyl`, `lean-r`, `stadium`, `sl-rect`, `subproc` and `circle` are changed into known kinds. `hex` and `hexagon` become `prepare`, which the screen draws as an unknown kind. The names on the right side of the table stay the same when changed again, so exporting a saved kind as `@{ shape }` and reading it back does not change the kind. Kind names are lowercased, and spaces and `_` become `-`.
- **A key in node id form is the node's own id.** If the key is left out, the id is the key, but if another node has a key like `n12`, it would clash with a node made later. So a key of the form `n12` is accepted only when it is the node's own id. Giving `n77` to `node.add` is treated the same as leaving out the key and is reported in the summary, and the same applies when a new node in Mermaid text is written as `n12`. Arrow and chart id forms (`e3`, `chart2`) and the leading words of Mermaid lines (`end`, `graph`, `flowchart`, `subgraph`, `style`, `classDef`, `class`, `click`, `linkStyle`, `direction`, `accTitle`, `accDescr`) are not accepted as keys. Such keys would make exported text impossible to read back. `from`, `to` and `node` look at the id first and, if not found, search by key.
- **Direction and title change only when written.** In both `replace` and `merge`, `flow.mermaid` changes the direction only when the direction is written on the first line, and the title only when it is written in the front matter (`---`, `title: ...`, `---`). When exporting with the range `mermaid`, a title, if any, is written in the front matter.
- **Nodes written with only a name and no shape.** An existing node keeps its kind and text, and a new node gets the name as its text and `process` as its kind.
- **Arrows in merge.** An arrow with the same two ends and the same name is treated as the same arrow, and only its line style changes. Other arrows are added. `replace` carries ids by the order between the same two nodes, as designed.
- **Syntax not written in the design is accepted too.** `[/글\]` and `[\글/]` are `manual`, `{{글}}` is `prepare`, and `(((글)))` is `connector`. Names can be written with `-. 글 .->` and `== 글 ==>`, several statements can go on one line with `;`, and `%%` at the end of a line is a comment. Character escapes such as `#quot;` and `#35;` are decoded. `:::이름` (class name) after a node is skipped and counted. `subgraph` and `end` lines are skipped, but the nodes and arrows inside are read. Lines without heads (`---`) and other ends (`--o`, `<-->`) are drawn as arrows toward the second node, and the count is written in the summary. Invisible lines (`~~~`) cannot be drawn, so they are rejected with the line number. Korean node names (`시작[...]`) are also rejected, with a note to write text inside the brackets. When exporting, `#` in text is written as `#35;` so it reads back the same.
- **Summary of flow.mermaid.** It writes the counts of nodes and arrows added, changed, unchanged and deleted, the keys and ids of new nodes, the kinds and counts of lines not read, and the check notices for the resulting flow.
- **Meaning of the check.** Notes are left out of the flow. Nodes not reached from the start are reported only when there is a start node, and nodes that do not reach an end only when there is an end node. These are written at the end of a full read and in the summary of `flow.mermaid`. The notices of `validate` only have kinds the core defines (such as position changed), so they were not used.
- **Text the AI reads.** Line breaks in text are written as `<br>` as in Mermaid, and the key is not written when it equals the id. Giving an arrow id as the range treats its two end nodes as the range (the design only mentioned node ids).
- **`rev` and `labels` were added to the selection content.** To the designed `{ format, nodes, edges }`, the drawn base revision and the names at that time were added, as in the mind map, to say what was deleted afterward.
- **Limits.** 300 nodes, 600 arrows, 500 characters of box text (up to 10 lines in the picture), 100 characters for arrow names, 200 characters for the title, and 100,000 characters of Mermaid text.
- **Layout details.** Arrows that loop back are found by going depth first in the order of the start node, nodes with no incoming arrow, then the rest. Layers are set by the longest path, and nodes with no incoming arrow (except the start node) are moved down to the layer right above where they go. The order within a layer is re-sorted up to twelve times by the average position of neighbors above and below, and the one with the fewest crossings is used. Horizontal positions keep the order and spacing and are placed as close as possible to the neighbors' average position. Forward arrows leave from the bottom edge of the box and cross between layers smoothly, and when several share one edge, they are spaced a little apart. Of the arrows leaving a decision, the one whose next point is closest leaves from the bottom vertex, and the rest leave from the side vertex on the side where they are placed. Arrows that loop back leave from the side of the lower node, pass between layers and through invisible points, and enter the side of the upper node. An arrow back to itself is a small loop on the right. Arrows touching a note are drawn dotted (the record's `line` stays as is). Arrow names are placed in the middle of the first gap between layers they cross, and that gap is widened enough for the name. Only the four basic operations and square root are used, with no trigonometric functions, so the isolated runner and the browser produce the same numbers.
- **Invisible points are capped at 1,500.** When we put 300 long-crossing arrows into a flow of 300 steps, the points reached tens of thousands and went over the 2-second limit of the isolated runner. Arrows beyond the limit are drawn straight without points (they may then pass over boxes). A picture with 300 nodes and 600 arrows takes about 0.4 seconds in the isolated runner.
- **Screen.** The icons in the top row are fit all, zoom in, zoom out, change direction and how to use, and at the right end are talk to the AI and save. There are two places to write to the AI. One appears right at the top left of the picture when something is picked (recommended by plugin-guide section 4.4), and the other opens as an overlay from the talk icon (for talking about the whole flowchart without picking anything). The text in the two panels is one. Dragging over a box or arrow also moves the picture. Undo keys inside the screen (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) are passed to the host. When a conflict occurs, a panel to choose mine or theirs appears at the top right. Screen text is English only (no Korean dictionary was added).
- **Changes by other participants are shown only as dots on new boxes.** At first, like the mind map, changed boxes and arrows were drawn dotted. But on this screen the AI writes almost everything, so on the person's side every arrow looked dotted and could not be told apart from dotted arrows (confirmed with a headless Edge screenshot). So the dotted display was dropped and, as designed, only newly created boxes get a small dot. The dot sits on the border for diamonds and round shapes too.
- **The core was not changed.** Sending selections, reporting pick-only, SVG output and the PNG the core makes all work with the current core contract. Flowchart was added to the list of bundled plugins in `packages/cli/src/cli.test.ts`, `scripts/measure-switch.mjs`, the repository `README.md` and the `README.md` table of this folder.

What was checked is as follows.

- `src/logic.test.ts` (18): chart and direction, adding and changing nodes (kind name changes, unknown kinds, key rules, rejecting text equal to a temporary name), arrows touching a node deleted with it, arrow operations, the kind name table, receiving Mermaid (shapes, arrows and names, chaining, `&`, quotes, comments, front matter title, lines not read), 15 kinds of syntax errors rejected with line numbers and nothing changed, ids carried by key in `replace`, `merge`, putting exported text back in gives the same work, AI reading and narrowed reading, the check, layout (loop-back arrows, long arrows, four directions, no overlap, determinism, decision vertices), time for a large flowchart, the layout text in the screen file being the same, selection description, SVG output, people and AI editing together, and sending the guidance examples as is succeeding.
- `src/screen.test.ts` (13): notice of the drawn basis, empty screen, clicking, dragging and picking, pick-only (`setPick`), the content of pointing and talking, changing direction, saving SVG and PNG, icon buttons and collapsed panels, read-only view, changes by other participants, the host's target notice and undo keys, the conflict panel.
- We confirmed that removing each of four logic rules one at a time (deleting touching arrows with a node, finding nodes by key in `replace`, rejecting the whole text if any line is wrong, finding loop-back arrows in layout) makes the test for that rule fail.
- `aic plugin pack` makes the bundle (7 files) without the notice "fix before uploading to the site" or other notices. The `dist/logic.js` in the bundle is the same as a fresh build.
- `check/core.check.mjs`: runs the real core (port 4631, SQLite in memory) and the host screen with headless Edge and checks eight steps (not in npm test). The empty screen notice; the AI's `flow.mermaid` (a decision, loop-back arrows, arrows crossing several layers) being drawn; boxes not overlapping, text inside boxes, and arrows not passing through other boxes (both top to bottom and left to right); `read_selection` reading a pick-only selection; sending with a message from the top panel; changing direction; after a `replace` that read and edited the Mermaid, nodes with the same key keeping their ids and the direction the person chose staying; saving SVG (the downloaded file equals the stored one); saving PNG. There are no browser console errors.

What is left is as follows.

- **Putting in many nodes at once is slow.** The core calls the plugin's `extractRefs` separately for each changed record (twice per record per request, about 11 milliseconds each), and reads the logic file anew on each call. One Mermaid text of 60 nodes took about 2.8 seconds, 2.7 seconds of which were these calls. This is the core's method, not the plugin's, so it was not changed. It would be faster if the core had a call that passes several records at once.
- **Dots on new boxes stay until the person sends an operation.** On the person's screen, the AI's changes are merged when the person sends an operation (such as changing direction), so a flowchart the AI first draws gets a dot on every box. Putting dots only on boxes created by the AI's last request might be better (for rawdev to decide).
- Arrow names can overlap other arrows. In a screenshot we saw the name of a long arrow from start to end placed right below the start, over another arrow.
- Unknown kinds are exported as `@{ shape: 이름 }` (the shape name), so exported text reads back as is in this plugin, but Mermaid's real drawing program may not know that shape.
- No samples were added. Whether an AI works from the guidance alone in a real AI chat window (plugin-guide section 7.6) has not been tried yet.

## 12. Recording and a picture that plays by itself (rawdev 2026-12-02)

rawdev asked for the flowchart, "add a recording feature" (녹화 기능 추가해줘). What is recorded is following the flow, unfolding and zooming. A box gets a fold mark; folding a box hides the flow after it, and unfolding shows it again along the arrows. Boxes never move: a box is always where the whole chart's layout puts it. The view changes with the moving and zooming the screen already has (the wheel, the zoom buttons, fit to screen). The version goes from 0.1.1 to 0.2.0. The division of work and the shared module are the same as for the mind map (032 section 39, from aic.mindmap 0.2.0), and Opus implemented it (aic.flowchart 0.2.0).

1. **What folding means.** The flow is read from forward arrows only. Arrows that the layout treats as going back, and arrows that return to their own box, are not part of it. Forward arrows always go to a lower layer, so they have no loops.
   - Only a box with a forward arrow going out has a fold mark. A box whose arrows only go back, and an end box, have none.
   - Starting from the boxes with no forward arrow coming in, a box is shown when it is reached by a forward arrow that leaves a box that is shown and not folded. So a box where two paths meet stays shown while at least one path to it is open.
   - An arrow is drawn when both ends are shown and the box it leaves is not folded. The same holds for arrows that go back and arrows that return to their own box.
   - The instructions said an arrow is drawn "only when both ends are shown". We also hide it when the box it leaves is folded, because otherwise folding a box whose arrows only go to a meeting box changes nothing, and the person feels the fold did not work. "Folding hides the flow after it" also covers the arrows that leave the box. This condition is one line in `fcFold` in `src/layout.js`, so it can be changed at once if rawdev decides otherwise.
2. **Fold marks and buttons.** A small circle sits 12 units outside the middle of the side where the flow leaves (the bottom side from top to bottom). When folded it grows and shows how many boxes hide when only that box is folded, or `+` when none hide (a box whose arrows only go to meeting boxes). Space folds and unfolds one selected box. Fold all and Unfold all were added to the top row (the same icons as the mind map), because following the flow one box at a time while recording needs everything folded first; folding only the first box and unfolding it shows everything at once. When the person has not set the view, the screen fits what is shown after each fold, and a recording writes that view too (as in the mind map). When the host points at a box behind folded boxes, only the folded boxes that lead to it are unfolded.
3. **Parent box (parentOf).** The shared module uses `parentOf` to decide where a hidden box comes out of and goes back into, the drawing order, and the extent of the view `"branch"`. The flowchart gives the dominator with an invisible root above the boxes that have no forward arrow coming in: the box right above, which every path to the box must pass through. Then the boxes that hide when only one box is folded are exactly the boxes below it in the dominator tree, and `"branch"` means "that box and the flow that can be reached only through it". The method the instructions gave as an example (the first incoming arrow in layer order) would put a meeting box under one path, so branch would include a box that does not hide when that path's box is folded.
   - Where it differs from the module's meaning: a box that hides only when several boxes are folded together (for example a meeting box that hides only when both paths are folded) comes out of and goes back into its dominator, not the box that was unfolded. A box reached from different start boxes has no parent (null), so it appears and disappears in place. This comes from `parentOf` being fixed in the shared module, which was not changed.
4. **Arrow names.** The shared module has no place to draw anything but nodes, so every named arrow gets a pseudo node (its id is `edge:` plus the arrow id). Its parent is the box the arrow leaves, and it is shown only while that arrow is drawn, so the name appears and hides with its arrow. Pseudo nodes have no fold mark, are refused in sequences and recordings (as not a node), and do not appear in the text the AI reads (the boxes inside a recording's view box). `"all"` and `"branch"` include the boxes of the names that are shown. A foldable box with nothing below it in the dominator tree gets one more pseudo node of size 0 on its first forward arrow, because the module draws fold marks only on nodes with something below them. It draws nothing.
5. **Lines.** Arrow heads are `marker`s that follow the direction of the line's end. When both ends are in place, the line's d is the layout's d. When an end is inside another box (before unfolding, after folding), each point moves by the ends' movement split by the share of the distance along the line. The number and kinds of commands stay the same, and the line grows with the box. At first the movement was split by the order of the points, and a headless Edge screenshot showed a long line that goes around zigzagging while it grew, so it was changed to the distance along the line. Lines and heads are `#6b7280`, which shows on a white background and on a transparent one (a dark slide). The still SVG file keeps `#4b5563`.
6. **Drawing.** Boxes have the same 11 shapes as the screen, and an unknown kind is a process box with the kind name in small letters. Shapes and text rows use `fcShapePaths`, `fcTextRows`, `fcTagRow` and `fcLabelRows` from `src/layout.js` as they are, and the file colors (`FC_FILE_COLORS`) moved from `logic.ts` to `src/layout.js` so the still and the moving files share them. The world and draw of the moving SVG are one function, `fcSequenceParts` in `src/layout.js`, and the logic (saving) and the screen (preview) use the same text. `build.mjs` puts the shared module between `// sequence:begin` and `// sequence:end`.
7. **Direction.** A sequence does not hold a direction; it is drawn in the chart's direction when it is saved or read, and the basis records that direction. A recording holds the direction when it was saved (`direction`). After the direction changes, the text the AI reads says the recording's boxes no longer match the picture. The direction button is off while recording.
8. **Keys in node places.** The node places of sequences and recordings (`folded`, the `node` of unfold and fold, the `node` of a view target) take node ids and keys, and keys are saved as node ids (like `from`, `to` and `node` of other operations). Ids of other records such as edges, the chart or sequences, and pseudo node ids, are refused. Unknown text is skipped and reported by the shared module. For the same reason, the function that finds a node now looks at node ids, then keys, then other records' ids, so a node whose key equals a sequence id (`sq1`) is found.
9. **The same as the mind map.** The records `sequence` (sq) and `recording` (rec); the operations `sequence.add` (from steps, or from a recording as it is), `sequence.update`, `sequence.remove`, `recording.add` and `recording.remove`; the limits (30 sequences, 20 recordings, 2000 events in one recording, pictures from 160 to 3840 pixels); the views in describe (`{ sequence, transparent }` and `{ transparent }`); sequences and recordings in a full read (before the check notices); recordings and sequences in `describeSelection` (and the sentence that a selected box was folded, so the flow after it was not seen); the record button (a red dot in a white circle, and while recording a red square with a slowly blinking red border); the box to tell the AI opening with the finished recording selected; the side panel list and step list (order, removal, length, repeat); preview; the Transparent background check box (remembered only in that browser); the guide to save with the AI's `save_output` and the view `{ sequence }`; and `SEQUENCE_GUIDE` in the aiGuide and the manual. The side panel button appears in the top row only when there are recordings or sequences.

What was checked:

- `src/sequence.test.ts` (19 tests): what folding means (meeting boxes, arrows that go back, arrows to their own box, boxes that cannot be folded), the parent box and the hidden counts (equal to the boxes that really hide, for every foldable box), pseudo nodes (present exactly while their arrow is drawn in all 64 folded sets, boxes never move), line commands and growing points, the extent of `"branch"`, operations and refusals, keys saved as ids, recordings and the text the AI reads, a recording after a direction change, selection description, the moving SVG (no script, passes the core's SVG check, the same file for the same state), the transparent background, the same text in QuickJS and V8, the last picture when drawn as PNG, and 300 nodes with 543 arrows and 200 steps in about 0.75 seconds in the isolated runner.
- `src/screen.test.ts` (21 tests, 7 new): fold marks and hiding, Fold all and Unfold all, Space, unfolding for a box the host points at, meeting boxes, recording events and times, the record button's look, the preview being the same text as the saved file, the step list, the view of a save, and the transparent background with localStorage.
- Breaking ten defended places one at a time makes tests fail: the arrow drawing condition, the dominator computation, growing lines, the size 0 pseudo node, refusing pseudo nodes, turning keys into ids, the transparent background, drawing hidden boxes, recording folds, and changing the direction while recording.
- `check/core.check.mjs`, 13 steps (5 new), with a real core (SQLite in memory, port 4631) and headless Edge: folding a decision hides three boxes while the end box reached by another path stays; after Fold all, recording unfolds, a fold again and a zoom, and when it stops the core keeps the recording and the box to tell the AI opens with that recording selected; a sequence made from the recording as it is plays and stops on its last picture; [Save the moving SVG] downloads a file that is the same text as the preview, has no script, and equals what the core kept (with the transparent background only the background rectangle line is missing); a sequence refined by the AI starts over when played again. Screenshots of the recording state and of a frame in the middle of playback were looked at. There are no browser console errors.

What remains:

- A person recording and an AI refining in a real AI chat, and putting the saved file into HTML Slides, have not been tried yet (they were for the mind map, tree and plan).
- The small fold circle sits on the start of the arrows that leave the box (as in the mind map). It is hard to click when the picture is zoomed far out.
- A recording's boxes are in the layout of the direction it was recorded in, so after a direction change the AI has to change them to node targets.
- If box text contains `javascript:`, the core's SVG check refuses the file. The still SVG has always been the same, and it is the core's rule, not the plugin's, so it was not changed.

## 13. Moving data (2026-12-06, core exchange step 2)

The core moves data between screens with export_data and import_data (`draft_plugin_exchange.md`, plugin guide section 3.12). The flowchart gives a graph and takes a graph, a list or a tree. The import calls `node.add`, `node.update`, `node.remove`, `edge.add`, `edge.update`, `edge.remove` and `chart.update` one after another, as a plan does, so text, kinds, lines and the limits (300 nodes, 600 edges) are checked the same way as for those operations.

- **What it gives.** `nodes` with `label` (left out when empty) and `kind`, `edges` with `label` (left out when empty) and `line`, and `direction` beside them. `key` is not exported: an imported box gets its own id as its key, as `node.add` without `key` does. With `records` or a sent selection, the picked boxes go with the arrows between them, and an edge id means its two boxes, as in a narrowed read. `notIncluded` lists the chart title (when there is one), playback sequences, recordings and arrows with one end outside.
- **What it takes.** A graph (node fields `label` and `kind`, edge fields `label` and `line`, and `direction` beside them), a list (`label` required, `kind`; each box is joined to the next) or a tree (`label` required, `kind`; each box is joined to its children). Places: `append`, and `replace`, where the data becomes the whole chart: boxes and arrows that are not in it are deleted, and the title, playback sequences and recordings stay. `direction` is used only with `replace`; with `append` a different direction is listed in `dropped`.
- **`label` is not required in a graph.** A box may have no text (a connector), and the core treats empty text as missing, so a required label would refuse the chart's own export. A graph node without `label` becomes a box without text. Lists and trees still require it.
- **Arrows.** An arrow is drawn when both ends were imported now or before from the same screen; the others are counted in `dropped`. In a list or a tree, a joining arrow is not drawn again when the same two boxes are already joined in the same direction.
- **Importing again** from the same screen updates the boxes and arrows made before (text, kind, ends, name and line) instead of adding new ones. A kind or a line missing from the data stays as it is. An arrow made before that was deleted together with a box is drawn again.
- **Refusals.** A refusal by an operation (text over 500 characters, a kind that is not a short name, the 301st box) refuses the whole import, with the item id in front.
- **Speed.** `node.add` and `edge.add` sorted every node or edge only to count them. They now count without sorting; the check is the same. An import of 250 boxes joined as a list took about 1.7 s in the runner, close to its 2 s limit, and now takes about 0.1 s; 300 boxes with 299 arrows take about 0.14 s.
- **Checks.** `src/exchange.test.ts` (7 tests): the declaration; export, its scopes and refusals; graph import with `append` and `replace`, keys, direction and importing again; a split import whose later arrows point at boxes from the earlier part; a list joined in order and imported again; a mind map tree with `map`; refusals and `dropped`; 300 boxes and 299 arrows within the runner's default limits, then `validate`.

## 14. Places the AI shows (2026-12-07, first stage of show_on_screen)

When the AI shows records of the flowchart with `show_on_screen`, the screen paints them in the AI highlight color (`draft_ai_show_on_screen.md`, plugin system section 6.2 item 5). The screen puts `supports: ["show"]` in `ready`.

- **What it paints.** A box gets a tinted background and a ring around it; an arrow gets its line and head painted. Showing an arrow paints only the arrow, not its two end boxes. The color is a CSS value of the screen (`--ai-show`, `#c2255c` on a light screen, `#f06595` on a dark one) and differs from the person's pick. The person's pick is not touched.
- **Bringing it into view.** If the place is behind a fold, the screen opens up to it; for an arrow it also unfolds the box the arrow leaves. An arrow uses its two end boxes for the view. Without `zoom` the scale stays; if the place already shows fully inside the edge margin (40 pixels) nothing moves, otherwise the place is moved to the center. With `zoom` the view zooms to fit the place and stops at 3x, this screen's largest scale (the shared module's cap is 4x).
- **When it clears.** It clears when the person clicks an empty spot or a box or arrow that is not painted. Clicking a painted box keeps it, and so does dragging the view. A `show-clear` (the person closed the band) and the next `show` also clear it. When the person clears it with a click, the screen sends `{ event: "show-clear", id }` to the host, so the band closes too. Time alone does not clear it.
- **Records the screen does not know yet.** A box the screen has not read yet is opened and moved to after the screen reads the next change.
- **Recording.** While recording, the moved view is recorded as if the person moved it. Opened places are not recorded, as with `focus`.
- **Checks.** One test in `src/screen.test.ts`: opening a folded place; painting boxes and arrows, and not painting an arrow's other end; `zoom` stopping at 3x; ignoring the same id; clicking a shown box, dragging the view, and clicking another box or an empty spot; `show-clear`.

## 15. Memo stickers on boxes (rawdev 2026-12-17)

As in the mind map, the person and the AI can attach core memos to boxes as stickers (commit a50a313).

- **Record.** `sticker` (id `st1`, `st2` ...), content `{ memo, node }`, no text of its own. Stickers go only on boxes, not on arrows. Arrows are thin to click and are drawn again by `flow.mermaid`, and core links can already point to arrows. Stickers are not drawn in the saved SVG, the PNG or the moving SVG.
- **Operations.** `sticker.add { memo, node }` (`memo` is a memo id, or a `$name` from `core.memo.add` in the same request; `node` is a box id or key), `sticker.attach { sticker, node }`, `sticker.remove { sticker }` (the memo stays). Refusals: no memo; an id that is not a memo; a flowchart record id given as the memo; attaching to an arrow (the message points to `core.link.add`); the same memo twice on one box; an id that is not a sticker; a narrowed read with a sticker id (read its box instead).
- **Weak references.** The references `sticker_memo` and `sticker_node` are soft. A sticker on a deleted box stays, and `validate` does not report it. The summaries of `node.remove` and of a `flow.mermaid` replace say how many stickers are left on deleted boxes. A box that keeps the same Mermaid key keeps its id and its stickers.
- **What the AI reads.** `read_concept` puts "N stickers" in the first line, a line "Sticker (stN): memo memoX" under each box, and a section "Stickers left on deleted boxes". A narrowed read includes the stickers of the boxes it shows. The Mermaid read adds only one line with the count.
- **Moving data.** `export_data` gives each node its `stickers` (memo ids). A graph or tree import takes stickers only with `options.keepStickers`; otherwise they are dropped with a note.
- **Screen.** A box with stickers shows a memo count badge at its top right. The side panel has "Stickers" ([+ Sticker], Edit, Move, Remove) and "Stickers on deleted boxes". While the panel is closed, a count button shows in the top row. The box tools have a [Stickers] icon, and the side panel button is now called "Side panel (stickers and playback)". Stickers are drawn after `readMemos` answers at the same base revision. Stickers of deleted memos are not drawn. Read-only views hide editing.
- **Exception to "the screen does not edit".** The person attaching, editing, moving and removing stickers is an exception, the same as in the mind map.

## 16. Link mark on boxes (rawdev 2026-12-17)

As in the mind map, a box that starts a core link (`lnkN`) shows a small mark (commit babe203).

- **Where it is drawn.** At the top left of the box (the memo count is at the top right). On a diamond, on rounded start and end boxes and on a small circle, it sits on the outline. Links that start from an arrow get no mark, the same as the connecting lines of the mind map.
- **Popup.** Clicking the mark opens a popup beside the box. It lists each link with its name and the number of targets on each screen, with the target text unfolded; clicking a link's header folds it. It closes when the mark is clicked again, on a click outside, on Esc, when the box is hidden or when the link is removed. It follows panning and zooming. It opens to the right first, then to the left, then below or above, and it is drawn above the side panel.
- **Reading.** Only when the host capabilities say `links: true`. `readLinks({})` tells which boxes start links, and `readLinks({ record })` gives the target text. Links are read again with the concept. If reading fails, the box is drawn as having no links. The AI makes links; people only read them, also in read-only views.
- **Not included.** The mark is not part of the layout, the saved SVG, the PNG or the moving SVG. Tab does not reach the mark, the same as in the mind map.
- **Shared code.** `packages/plugin-sdk/src/links.js`, put into the screen by `build.mjs`. The plugin-sdk test `links.test.ts` checks that the copy is the same.
